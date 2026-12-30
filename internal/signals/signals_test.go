package signals

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/relay"
)

// fakeGitHub answers each path with the JSON set for it.
type fakeGitHub struct {
	mu     sync.Mutex
	routes map[string]string
	// onRead runs before answering a path.
	onRead func(path string)
}

func (f *fakeGitHub) set(path, body string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.routes[path] = body
}

func (f *fakeGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	body, ok := f.routes[r.URL.Path]
	hook := f.onRead
	f.mu.Unlock()
	if hook != nil {
		hook(r.URL.Path)
	}
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	_, _ = w.Write([]byte(body))
}

// fakeHooks only answers what reception needs.
type fakeHooks struct {
	hooks
	list []data.RelayWebhook
}

func (f fakeHooks) Webhooks(context.Context) ([]data.RelayWebhook, error) { return f.list, nil }
func (f fakeHooks) SetInterests(context.Context, []string) error          { return nil }

type fixture struct {
	s         *Service
	gh        *fakeGitHub
	events    []Event
	interests []Interest
	clock     time.Time
	sinkErr   error
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{gh: &fakeGitHub{routes: map[string]string{}}, clock: time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)}
	server := httptest.NewServer(f.gh)
	t.Cleanup(server.Close)
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "s.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Exec(`CREATE TABLE signal_cursors(key text primary key, value text not null, updated_at text not null)`); err != nil {
		t.Fatal(err)
	}
	client := github.New(func(context.Context) (map[string]string, error) {
		return map[string]string{"https://github.com/o/r": "p"}, nil
	}, nil)
	if !client.UseSimulator(server.URL) {
		t.Fatal("simulator rejected")
	}
	f.s = New(Options{GitHub: client, DB: db, Poll: true,
		Sink: func(_ context.Context, e Event) error {
			if f.sinkErr == nil {
				f.events = append(f.events, e)
			}
			return f.sinkErr
		},
		Interests: func(context.Context) ([]Interest, error) { return f.interests, nil },
	})
	f.s.now = func() time.Time { return f.clock }
	return f
}

// commit defines the checks of a commit; conclusion "" means running.
func (f *fixture) commit(sha string, runID, conclusion string) {
	status := "completed"
	if conclusion == "" {
		status = "in_progress"
	}
	path := "/repos/o/r/commits/" + sha
	f.gh.set(path+"/check-runs", `{"total_count":1,"check_runs":[{"id":`+runID+`,"name":"test","status":"`+status+
		`","conclusion":"`+conclusion+`","completed_at":"2026-01-01T11:00:00Z"}]}`)
	f.gh.set(path+"/check-suites", `{"total_count":0,"check_suites":[]}`)
	f.gh.set(path+"/status", `{"total_count":0,"statuses":[]}`)
}

func (f *fixture) pull(sha string) {
	f.gh.set("/repos/o/r/pulls/1", `{"number":1,"head":{"ref":"feat","sha":"`+sha+`"}}`)
}

func (f *fixture) cycle(t *testing.T, after time.Duration) {
	t.Helper()
	f.clock = f.clock.Add(after)
	if err := f.s.cycle(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func ciInterest() []Interest {
	return []Interest{{Repo: "o/r", Types: []string{CIFinished}, Number: 1}}
}

func TestWorkflowCompletionWakesCIWithoutDelay(t *testing.T) {
	f := newFixture(t)
	f.interests = ciInterest()
	f.pull("a")
	f.commit("a", "1", "success")
	const path = "/repos/o/r/actions/runs"
	const running = `{"id":2,"name":"release","head_sha":"a","status":"in_progress"}`
	const done = `{"id":2,"name":"release","head_sha":"a","status":"completed","conclusion":"success","updated_at":"2026-01-01T12:00:00Z"}`
	// The first job finished; publish does not even have a check yet.
	f.gh.set(path, `{"workflow_runs":[`+running+`]}`)
	f.cycle(t, 0)
	if len(f.events) != 0 {
		t.Fatal("early success between jobs")
	}
	f.gh.set(path, `{"workflow_runs":[`+done+`]}`)
	ctx := context.Background()
	for range 2 {
		if err := f.s.onEvent(ctx, delivery("workflow_run",
			`{"repository":{"full_name":"o/r"},"action":"completed","workflow_run":`+done+`}`)); err != nil {
			t.Fatal(err)
		}
		f.cycle(t, 0)
	}
	// Both raw deliveries, but just one aggregate.
	if len(f.events) != 3 || f.events[1].Type != CIFinished || f.events[1].Result != Success {
		t.Fatalf("events = %+v", f.events)
	}
	got, err := f.s.Current(ctx, f.interests[0])
	if err != nil || len(got) != 1 || got[0].ID != f.events[1].ID || !got[0].IncludesWorkflow("release") || got[0].IncludesWorkflow("android") {
		t.Fatalf("immediate confirmation = %+v, %v", got, err)
	}
}

func TestAggregateRequiresAllPhases(t *testing.T) {
	f := newFixture(t)
	f.interests = ciInterest()
	f.pull("a")
	f.commit("a", "1", "skipped")
	f.cycle(t, 0)
	f.commit("a", "2", "success")
	const path = "/repos/o/r/commits/a/"
	f.gh.set(path+"check-suites", `{"check_suites":[{"status":"queued","app":{"slug":"github-actions"}}]}`)
	f.cycle(t, pollIdle)
	f.gh.set(path+"check-suites", `{"check_suites":[{"status":"queued","app":{"slug":"other"}}]}`)
	f.gh.set(path+"status", `{"statuses":[{"id":3,"state":"pending"}]}`)
	f.cycle(t, pollRunning)
	if len(f.events) != 0 {
		t.Fatalf("premature event = %+v", f.events)
	}
	f.gh.set(path+"status", `{"statuses":[{"id":4,"state":"success"}]}`)
	f.gh.set("/repos/o/r/actions/runs", `{"workflow_runs":[{"id":5,"name":"release","status":"completed","conclusion":"success"},{"id":6,"name":"android","status":"completed","conclusion":"failure"}]}`)
	f.cycle(t, pollRunning)
	if len(f.events) != 1 || !f.events[0].IncludesWorkflow("release") || f.events[0].Result != Failure {
		t.Fatalf("events = %+v", f.events)
	}
}

func TestRerunIsAnotherEvent(t *testing.T) {
	f := newFixture(t)
	f.interests = ciInterest()
	f.pull("a")
	f.commit("a", "1", "failure")
	f.cycle(t, 0)
	f.cycle(t, pollIdle)
	f.commit("a", "2", "failure")
	f.cycle(t, pollIdle)
	if len(f.events) != 2 || f.events[0].ID == f.events[1].ID || len(f.events[0].Failed) != 1 {
		t.Fatalf("events = %+v", f.events)
	}
}

func TestStaleCommitIsNotEmitted(t *testing.T) {
	f := newFixture(t)
	f.interests = ciInterest()
	f.pull("a")
	f.commit("a", "1", "failure")
	f.commit("b", "2", "")
	// A push lands while the checks of the old commit are read.
	f.gh.onRead = func(path string) {
		if strings.HasSuffix(path, "/a/status") {
			f.pull("b")
		}
	}
	f.cycle(t, 0)
	if len(f.events) != 0 {
		t.Fatalf("events = %+v", f.events)
	}
}

func TestOtherPullIsNotRead(t *testing.T) {
	f := newFixture(t)
	f.interests = ciInterest()
	f.pull("a")
	f.commit("a", "1", "")
	f.cycle(t, 0)
	f.s.mark("o/r", ciHint{numbers: []int{2}, branches: []string{"other"}, sha: "z"})
	if f.s.targets["o/r#1"].next.IsZero() {
		t.Fatal("an unrelated delivery marked the pull request")
	}
	f.s.mark("o/r", ciHint{sha: "a"})
	if !f.s.targets["o/r#1"].next.IsZero() {
		t.Fatal("the pull request was not marked")
	}
}

func delivery(event, body string) relay.Event {
	return relay.Event{ID: "d1", WebhookID: "w", Kind: relay.KindGitHub, Repo: "o/r",
		Headers: map[string]string{"x-github-event": event}, Body: []byte(body), ReceivedAt: time.Now()}
}

func TestRelayAndPollShareIDs(t *testing.T) {
	f := newFixture(t)
	f.interests = []Interest{{Repo: "o/r", Types: []string{IssueOpened}}}
	issue := `{"number":3,"title":"x","created_at":"2026-01-01T12:00:00Z","user":{"login":"u"}}`
	f.gh.set("/repos/o/r/issues", `[]`)
	f.cycle(t, 0)
	err := f.s.onEvent(context.Background(), delivery("issues",
		`{"action":"opened","repository":{"full_name":"O/R"},"issue":`+issue+`}`))
	if err != nil {
		t.Fatal(err)
	}
	f.gh.set("/repos/o/r/issues", `[`+issue+`]`)
	f.cycle(t, pollRelayed)
	if len(f.events) != 2 || f.events[0].ID != f.events[1].ID || f.events[1].Via != ViaPoll {
		t.Fatalf("events = %+v", f.events)
	}
	// The cursor keeps the poll from repeating it.
	f.cycle(t, pollRelayed)
	if len(f.events) != 2 {
		t.Fatalf("events = %+v", f.events)
	}
}

func TestWrongRepositoryAndSinkFailure(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	if err := f.s.onEvent(ctx, delivery("issues", `{"action":"opened","repository":{"full_name":"x/y"},"issue":{"number":1}}`)); err != nil || len(f.events) != 0 {
		t.Fatal("a delivery of another repository was accepted")
	}
	if err := f.s.onEvent(ctx, delivery("issues", `not json`)); err != nil {
		t.Fatal("an invalid body must not be retried")
	}
	f.sinkErr = errors.New("down")
	if err := f.s.onEvent(ctx, delivery("issues", `{"action":"opened","repository":{"full_name":"o/r"},"issue":{"number":1}}`)); err == nil {
		t.Fatal("a sink failure must be retried")
	}
}

func TestGenericPayload(t *testing.T) {
	e := genericEvent(relay.Event{ID: "d", Body: []byte(`{"a":1}`), Test: true})
	raw, _ := json.Marshal(e.Payload)
	if e.ID != "webhook:d" || !e.Test || string(raw) != `{"a":1}` {
		t.Fatalf("event = %+v", e)
	}
	if genericEvent(relay.Event{Body: []byte(`[1]`)}).Payload != nil {
		t.Fatal("only objects have a payload")
	}
}

func TestRelayOutageFallsBackToPolling(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	f.s.relay = fakeHooks{list: []data.RelayWebhook{{ID: "w", Kind: relay.KindGitHub, Repo: "o/r", ExternalID: "1", Enabled: 1}}}
	f.s.onStatus(true)
	if got := f.s.Delivery(ctx, "o/r", ""); got != "relay" {
		t.Fatal(got)
	}
	f.s.onStatus(false)
	if got := f.s.Delivery(ctx, "o/r", ""); got != "poll" {
		t.Fatal(got)
	}
}

func TestFirstPollAfterSubscriptionAndBrokenFeed(t *testing.T) {
	f := newFixture(t)
	f.interests = []Interest{{Repo: "o/r", Types: []string{PullMerged}, Number: 1, Since: f.clock}}
	f.gh.set("/repos/o/r/pulls", `[{"number":1,"merged_at":"2026-01-01T12:00:01Z"}]`)
	f.cycle(t, time.Second)
	if len(f.events) != 1 || f.events[0].Type != PullMerged {
		t.Fatalf("lost merge = %+v", f.events)
	}
	f.interests = append(ciInterest(), Interest{Repo: "o/r", Types: []string{IssueOpened}})
	f.pull("a")
	f.commit("a", "1", "success")
	if err := f.s.Refresh(context.Background()); err == nil || len(f.events) != 2 || f.events[1].Type != CIFinished {
		t.Fatalf("broken issue feed suppressed CI: %+v, %v", f.events, err)
	}
}

func TestWebhookAheadOfActionsAPI(t *testing.T) {
	f := newFixture(t)
	f.interests = []Interest{{Repo: "o/r", Types: []string{CIFinished}, Branch: "main"}}
	f.gh.set("/repos/o/r/branches/main", `{"commit":{"sha":"a"}}`)
	f.commit("a", "1", "")
	f.cycle(t, 0)
	f.commit("a", "1", "success")
	const path = "/repos/o/r/actions/runs"
	f.gh.set(path, `{"workflow_runs":[{"id":2,"run_attempt":1,"status":"completed","conclusion":"success"}]}`)
	ctx := context.Background()
	if err := f.s.onEvent(ctx, delivery("workflow_run", `{"repository":{"full_name":"o/r"},"action":"completed","workflow_run":{"id":2,"run_attempt":2,"head_sha":"a","conclusion":"failure"}}`)); err != nil {
		t.Fatal(err)
	}
	f.cycle(t, 0)
	if got, err := f.s.Current(ctx, f.interests[0]); err != nil || len(got) > 0 || len(f.events) != 1 {
		t.Fatalf("previous attempt accepted: %+v, %v", got, err)
	}
	f.gh.set(path, `{"workflow_runs":[{"id":2,"run_attempt":2,"status":"completed","conclusion":"failure"}]}`)
	f.cycle(t, tick)
	if len(f.events) != 2 || f.events[1].Type != CIFinished || f.events[1].Result != Failure {
		t.Fatalf("events = %+v", f.events)
	}
}
