package runtime

import (
	"context"
	"os"
	"testing"

	"github.com/migueel15/dory/internal/harness"
)

type oneShotProvider struct {
	turns chan Turn
}

func (p oneShotProvider) Info() harness.Info {
	return harness.Info{ID: "one", Driver: "one", Name: "One"}
}

func (p oneShotProvider) Detect(context.Context) harness.Status {
	return harness.Status{ID: "one", Installed: true}
}

func (p oneShotProvider) Start(_ context.Context, turn Turn) (harness.Session, error) {
	p.turns <- turn
	events := make(chan harness.Event, 2)
	events <- harness.TextDone{ItemID: turn.RunID + ":assistant", Kind: harness.Assistant, Text: "Título breve"}
	events <- harness.TurnEnded{Reason: harness.Completed}
	close(events)
	return adapt(events, nil), nil
}

func TestOneShotRunsLightweightAndCleansUp(t *testing.T) {
	turns := make(chan Turn, 1)
	m := NewManager(nil, nil, "n", t.TempDir(), testNodeState(t), nil, oneShotProvider{turns: turns})
	answer, err := m.OneShot(t.Context(), "one", "model-x", "escribe un título")
	if err != nil {
		t.Fatal(err)
	}
	if answer != "Título breve" {
		t.Fatalf("answer = %q, want Título breve", answer)
	}
	turn := receive(t, turns)
	if !turn.Lightweight || turn.Model != "model-x" || turn.Text != "escribe un título" || turn.Dir == "" {
		t.Fatalf("turn = %+v", turn)
	}
	if _, err := os.Stat(turn.Dir); !os.IsNotExist(err) {
		t.Fatalf("temporary directory %q was not removed: %v", turn.Dir, err)
	}
}

type listingProvider struct{ oneShotProvider }

func (listingProvider) List(context.Context, harness.Paths) []harness.External {
	return []harness.External{{ID: "title", Dir: "/tmp/dory-oneshot-123"}, {ID: "mine", Dir: "/home/me/repo"}}
}

func (listingProvider) Read(context.Context, harness.External) ([]harness.Message, error) {
	return nil, nil
}

func (listingProvider) SessionFile(harness.Paths, string) string { return "" }

func TestListExternalHidesOneShots(t *testing.T) {
	m := NewManager(nil, nil, "n", t.TempDir(), testNodeState(t), nil, listingProvider{})
	if got := m.ListExternal(t.Context(), harness.Paths{}); len(got) != 1 || got[0].ID != "mine" {
		t.Fatalf("external sessions = %+v", got)
	}
}
