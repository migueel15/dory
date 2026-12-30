package relay

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/relay/worker"
)

const otherNode = "OTHER"

// remotePair links f with another node, which runs what f asks for. The
// consent of the other node waits for its return address.
func remotePair(t *testing.T) (f, other *fixture, catch *func(context.Context, string) error, calls *[]string) {
	t.Helper()
	poll, previous := remotePoll, catchReturn
	remotePoll = 5 * time.Millisecond
	catch, calls = new(func(context.Context, string) error), &[]string{}
	catchReturn = func(complete func(context.Context, string) error) func() {
		*catch = complete
		return func() {}
	}
	t.Cleanup(func() { remotePoll, catchReturn = poll, previous })

	f, other = newFixture(t), newFixture(t)
	for _, n := range []*fixture{f, other} {
		if got := n.setup(t, ActionCreate); got.State != SetupDone {
			t.Fatalf("state = %s %s", got.State, got.Error)
		}
	}
	other.cloud.manual = true
	f.service.opts.Call = func(ctx context.Context, node, method, path string, in, out any) error {
		if node != otherNode {
			return apperr.New(apperr.Unreachable, "unreachable")
		}
		raw, _ := json.Marshal(in)
		var body struct {
			Action      string `json:"action"`
			Node        string `json:"node"`
			CallbackURL string `json:"callback_url"`
		}
		_ = json.Unmarshal(raw, &body)
		var answer any
		var err error
		switch method + " " + path {
		case "POST /api/relay/setup":
			*calls = append(*calls, "begin")
			answer, err = other.service.BeginSetup(ctx, body.Action, body.Node)
		case "POST /api/relay/setup/complete":
			*calls = append(*calls, "complete "+body.CallbackURL)
			err = other.service.CompleteSetup(ctx, body.CallbackURL)
		case "DELETE /api/relay/setup":
			*calls = append(*calls, "cancel")
			other.service.CancelSetup()
		case "GET /api/relay":
			answer, err = other.service.View(ctx)
		default:
			return fmt.Errorf("unexpected call %s %s", method, path)
		}
		if err != nil || out == nil {
			return err
		}
		raw, _ = json.Marshal(answer)
		return json.Unmarshal(raw, out)
	}
	return f, other, catch, calls
}

func waitSetup(t *testing.T, s *Service, state string) Setup {
	t.Helper()
	var last *Setup
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		v, err := s.View(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if last = v.Setup; last != nil && last.State == state {
			return *last
		}
	}
	t.Fatalf("setup = %+v, want %s", last, state)
	return Setup{}
}

func TestRemoteOwner(t *testing.T) {
	f, other, catch, calls := remotePair(t)
	got, err := f.service.BeginSetup(t.Context(), ActionUpdate, otherNode)
	if err != nil || got.AuthURL == "" || got.Node != otherNode {
		t.Fatalf("setup = %+v, %v", got, err)
	}
	if err := (*catch)(t.Context(), "return"); err != nil {
		t.Fatal(err)
	}
	if got := waitSetup(t, f.service, SetupDone); got.Node != otherNode {
		t.Fatalf("setup = %+v", got)
	}
	// Only the chosen node talked to Cloudflare.
	if len(f.cloud.deployed) != 1 || len(other.cloud.deployed) != 2 {
		t.Fatalf("deployed = %v, %v", f.cloud.deployed, other.cloud.deployed)
	}
	if want := []string{"begin", "complete return"}; fmt.Sprint(*calls) != fmt.Sprint(want) {
		t.Fatalf("calls = %v", *calls)
	}
}

func TestRemoteOwnerCancel(t *testing.T) {
	f, other, _, calls := remotePair(t)
	if _, err := f.service.BeginSetup(t.Context(), ActionUpdate, otherNode); err != nil {
		t.Fatal(err)
	}
	f.service.CancelSetup()
	if (*calls)[len(*calls)-1] != "cancel" {
		t.Fatalf("calls = %v", *calls)
	}
	for _, s := range []*Service{f.service, other.service} {
		if v, err := s.View(t.Context()); err != nil || v.Setup != nil {
			t.Fatalf("setup = %+v, %v", v.Setup, err)
		}
	}
}

func TestRemoteOwnerFailures(t *testing.T) {
	f, other, _, _ := remotePair(t)
	if _, err := f.service.BeginSetup(t.Context(), ActionDelete, otherNode); err == nil {
		t.Fatal("only an update can run on another node")
	}
	if _, err := f.service.BeginSetup(t.Context(), ActionUpdate, "OFFLINE"); err == nil {
		t.Fatal("the node is offline")
	}
	if v, err := f.service.View(t.Context()); err != nil || v.Setup != nil && v.Setup.State != SetupDone {
		t.Fatalf("setup = %+v, %v", v.Setup, err)
	}
	// The error of the other node reaches this one.
	other.relay.failPut = true
	if _, err := f.service.BeginSetup(t.Context(), ActionUpdate, otherNode); err != nil {
		t.Fatal(err)
	}
	if err := f.service.CompleteSetup(t.Context(), "return"); err != nil {
		t.Fatal(err)
	}
	if got := waitSetup(t, f.service, SetupFailed); got.Error == "" || got.Node != otherNode {
		t.Fatalf("setup = %+v", got)
	}
}

// The owner deploys its own version, so only it knows whether there is an update.
func TestUpdateAvailableFollowsOwner(t *testing.T) {
	f := newFixture(t)
	if got := f.setup(t, ActionCreate); got.State != SetupDone {
		t.Fatalf("state = %s %s", got.State, got.Error)
	}
	var owner View
	var down error
	f.service.opts.Call = func(_ context.Context, node, _, path string, _, out any) error {
		if node != otherNode || path != "/api/relay" {
			return fmt.Errorf("unexpected call %s %s", node, path)
		}
		*out.(*View) = owner
		return down
	}
	check := func(step, version string, want bool) {
		t.Helper()
		if _, err := f.store.Relays().Patch(t.Context(), data.RelayID, data.Fields{"owner_node": otherNode, "worker_version": version}); err != nil {
			t.Fatal(err)
		}
		if err := f.service.reconcile(t.Context()); err != nil {
			t.Fatal(err)
		}
		if v, err := f.service.View(t.Context()); err != nil || v.UpdateAvailable != want {
			t.Fatalf("%s: update = %v, %v", step, v.UpdateAvailable, err)
		}
	}
	owner = View{IsOwner: true, Version: "0"}
	check("this node is newer than the owner", "0", false)
	owner = View{IsOwner: true, Version: worker.Version, UpdateAvailable: true}
	check("the owner is newer than this node", worker.Version, true)
	down = apperr.New(apperr.Unreachable, "unreachable")
	check("the owner is off", worker.Version, true)
	check("deployed meanwhile", "2", false)
	down, owner = nil, View{Version: "2", UpdateAvailable: true}
	check("it is no longer the owner", "2", false)
}
