package github

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestWatchAddedRepository(t *testing.T) {
	for _, tc := range []struct {
		name      string
		preloaded bool
		failFirst bool
	}{
		{name: "first poll"},
		{name: "overview already opened", preloaded: true},
		{name: "retry after 304", failFirst: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var attempts atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/graphql" {
					if r.Header.Get("If-None-Match") == `"v1"` {
						w.WriteHeader(http.StatusNotModified)
						return
					}
					w.Header().Set("ETag", `"v1"`)
					if r.URL.Path == "/repos/o/new/issues" {
						w.Write([]byte(`[{"number":7,"state":"open","updated_at":"a"}]`))
						return
					}
					w.Write([]byte("[]"))
					return
				}
				var query struct {
					Variables map[string]string `json:"variables"`
				}
				if err := json.NewDecoder(r.Body).Decode(&query); err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				if query.Variables["name"] == "old" {
					w.Write([]byte(`{"data":{"repository":{}}}`))
					return
				}
				if attempts.Add(1) == 1 && tc.failFirst {
					w.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				w.Write([]byte(`{"data":{"repository":{"issues":{"nodes":[{"id":"I_7","number":7,"state":"OPEN"}]}}}}`))
			}))
			defer srv.Close()
			repos := map[string]string{"https://github.com/o/old": "project"}
			c := New(func(context.Context) (map[string]string, error) { return repos, nil },
				NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
			c.Base = srv.URL
			ctx := context.Background()
			c.watchOnce(ctx, func() {})
			repos["https://github.com/o/new"] = "project"
			if tc.preloaded {
				c.byRepo["o/new"] = repoData{issues: []Issue{{NodeID: "I_7", Number: 7}}}
			}
			notifications := 0
			changed := func() {
				notifications++
				for _, snap := range c.IssueSnapshots() {
					if snap.Repo == "o/new" && len(snap.Open) == 1 && snap.Open[0].NodeID == "I_7" {
						return
					}
				}
				t.Error("new issue unavailable when the board was notified")
			}
			if tc.failFirst {
				c.watchOnce(ctx, changed)
				if notifications != 0 || attempts.Load() != 1 {
					t.Fatalf("failed load: %d notifications, %d attempts", notifications, attempts.Load())
				}
			}
			c.watchOnce(ctx, changed)
			if notifications != 1 {
				t.Fatalf("first successful poll: got %d notifications, want 1", notifications)
			}
			before := attempts.Load()
			c.watchOnce(ctx, changed)
			if notifications != 1 || attempts.Load() != before {
				t.Error("unchanged repository was refreshed again")
			}
		})
	}
}

func TestFinalState(t *testing.T) {
	cases := []struct {
		state         string
		draft, merged bool
		want          string
	}{
		{"open", false, false, "open"},
		{"open", true, false, "draft"},
		{"closed", false, true, "merged"},
		{"closed", false, false, "closed"},
	}
	for _, c := range cases {
		if got := finalState(c.state, c.draft, c.merged); got != c.want {
			t.Errorf("%+v: got %s", c, got)
		}
	}
}

func TestPollRepoETag(t *testing.T) {
	var polls atomic.Int32
	t.Cleanup(func() { states.Delete("o/r#7"); states.Delete("o/r#feat/x") })
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		poll := polls.Add(1)
		if poll == 1 {
			w.Header().Set("ETag", `"v1"`)
			w.Write([]byte(`[{"number":7,"state":"open","draft":true,"updated_at":"a","head":{"ref":"feat/x"}}]`))
			return
		}
		if tag := r.Header.Get("If-None-Match"); tag != `"v1"` {
			t.Errorf("poll %d: If-None-Match = %q", poll, tag)
		}
		if poll == 2 {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"v2"`)
		w.Write([]byte(`[{"number":7,"state":"open","draft":false,"updated_at":"b","head":{"ref":"feat/x"}}]`))
	}))
	defer srv.Close()
	c := New(nil, NewAuth(t.TempDir()+"/token", func(context.Context) string { return "t" }))
	c.Base = srv.URL
	ctx := context.Background()
	if changed, _, err := c.pollRepo(ctx, "o/r"); err != nil || changed {
		t.Fatalf("first poll: %v %v", changed, err)
	}
	if changed, _, err := c.pollRepo(ctx, "o/r"); err != nil || changed {
		t.Fatalf("304 poll: %v %v", changed, err)
	}
	if changed, _, err := c.pollRepo(ctx, "o/r"); err != nil || !changed {
		t.Fatalf("changed poll: %v %v", changed, err)
	}
	if e, ok := states.Load("o/r#feat/x"); !ok || e.(stateEntry).ref.State != "open" {
		t.Fatalf("branch state: %+v", e)
	}
}

func TestHasPendingCIAndFingerprint(t *testing.T) {
	idle := []Pull{{Number: 1, CI: "SUCCESS", CIPassed: 3}}
	if hasPendingCI(idle) {
		t.Fatal("expected no pending CI")
	}
	running := []Pull{{Number: 1, CI: "PENDING", CIPassed: 2, CIPending: 1}}
	if !hasPendingCI(running) {
		t.Fatal("expected pending CI")
	}
	if ciFingerprint(idle) == ciFingerprint(running) {
		t.Fatal("expected different CI fingerprints")
	}
}

func TestCITracksLatestSuitesAndVisibleJobs(t *testing.T) {
	var w wireCI
	if err := json.Unmarshal([]byte(`{
		"id":"commit",
		"checkSuites":{"nodes":[
			{"id":"empty","status":"QUEUED"},
			{"id":"ready","workflowRun":{"workflow":{"id":"a"},"runNumber":2,"runAttempt":2},"status":"IN_PROGRESS"},
			{"id":"draft","workflowRun":{"workflow":{"id":"a"},"runNumber":1},"status":"COMPLETED","conclusion":"SKIPPED"},
			{"id":"retry","workflowRun":{"workflow":{"id":"a"},"runNumber":2,"runAttempt":1},"status":"COMPLETED","conclusion":"FAILURE"},
			{"id":"other","workflowRun":{"workflow":{"id":"b"},"runNumber":1},"status":"COMPLETED","conclusion":"SUCCESS"}
		]},
		"statusCheckRollup":{"state":"SUCCESS","contexts":{
			"statusContextCountsByState":[{"state":"SUCCESS","count":1}],
			"nodes":[
				{"checkSuite":{"id":"draft"},"status":"COMPLETED","conclusion":"SKIPPED"},
				{"checkSuite":{"id":"retry"},"status":"COMPLETED","conclusion":"FAILURE"},
				{"checkSuite":{"id":"ready"},"status":"COMPLETED","conclusion":"SKIPPED"},
				{"checkSuite":{"id":"other"},"status":"COMPLETED","conclusion":"SUCCESS"},
				{"checkSuite":{"id":"ready"},"status":"QUEUED"}
			]
		}}
	}`), &w); err != nil {
		t.Fatal(err)
	}
	expect := func(state string, passed, failed, pending int) {
		t.Helper()
		var p Pull
		w.apply(t.Context(), nil, &p)
		if p.CI != state || p.CIPassed != passed || p.CIFailed != failed || p.CIPending != pending {
			t.Fatalf("want %s %d/%d/%d, got %+v", state, passed, failed, pending, p)
		}
	}
	expect("PENDING", 3, 0, 1)
	job := &w.Rollup.Contexts.Nodes[4]
	job.Status, job.Conclusion = "COMPLETED", "SUCCESS"
	expect("PENDING", 4, 0, 0) // between phases
	run := &w.CheckSuites.Nodes[1]
	run.Status, run.Conclusion = "COMPLETED", "SUCCESS"
	expect("SUCCESS", 4, 0, 0)
	job.Conclusion, run.Conclusion = "CANCELLED", "CANCELLED"
	expect("CANCELLED", 3, 1, 0)
	job.Conclusion = "FAILURE"
	expect("FAILURE", 3, 1, 0)
}

func TestOverviewRejectsLateCI(t *testing.T) {
	c := New(nil, nil)
	now := time.Now()
	c.storeRepo("o/r", repoData{started: now, pulls: []Pull{{Number: 1, CI: "SUCCESS", ciRef: "head"}}})
	if c.storeRepo("o/r", repoData{started: now.Add(-time.Second), pulls: []Pull{{Number: 1, CI: "PENDING"}}}) ||
		c.byRepo["o/r"].pulls[0].CI != "SUCCESS" {
		t.Fatal("late response replaced the completed checks")
	}
	if !c.storeRepo("o/r", repoData{started: now.Add(time.Second), pulls: []Pull{{Number: 1, CI: "SUCCESS", ciRef: "next"}}}) {
		t.Fatal("new head with the same counts must notify the board")
	}
}
