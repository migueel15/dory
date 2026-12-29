package opencode

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
)

// catalogWait bounds how long a new server may take to load its models; until
// then it answers that the model does not exist.
const catalogWait = 15 * time.Second

// errNoGenerate says this OpenCode has no stateless generation.
var errNoGenerate = errors.New("opencode: no stateless generation")

// modelRef is how the API names the model of a turn; nil means the default.
func modelRef(t harness.Turn) map[string]string {
	provider, model, ok := strings.Cut(t.Model, "/")
	if !ok {
		return nil
	}
	ref := map[string]string{"providerID": provider, "id": model}
	if t.Effort != "" {
		ref["variant"] = t.Effort
	}
	return ref
}

// generate answers a one-shot turn without a session, so nothing is saved.
func (a *openCodeAPI) generate(ctx context.Context, t harness.Turn) (string, error) {
	body := map[string]any{"prompt": t.Text}
	if ref := modelRef(t); ref != nil {
		body["model"] = ref
	}
	deadline := time.Now().Add(catalogWait)
	for {
		var res struct {
			Data struct {
				Text string `json:"text"`
			} `json:"data"`
		}
		err := a.do(ctx, http.MethodPost, "/api/experimental/generate/text", body, &res)
		if err == nil {
			return res.Data.Text, nil
		}
		var status *openCodeStatus
		if !errors.As(err, &status) {
			return "", err
		}
		missing := status.code == http.StatusNotFound || status.code == http.StatusMethodNotAllowed
		if !missing {
			return "", err
		}
		if !strings.Contains(status.text, "ModelNotFound") {
			return "", errNoGenerate
		}
		if time.Now().After(deadline) {
			return "", err
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
}

// runOnce runs a one-shot turn through generate. It returns false when the
// turn needs a session because this OpenCode cannot do without one.
func (s *openCodeSession) runOnce(ctx context.Context, events chan<- harness.Event) bool {
	text, err := s.api.generate(ctx, s.turn)
	if errors.Is(err, errNoGenerate) {
		return false
	}
	if err != nil {
		events <- kit.ProcessEnd(ctx.Err(), err, "")
		return true
	}
	events <- harness.TextDone{ItemID: s.turn.RunID + ":assistant", Kind: harness.Assistant, Text: text}
	events <- harness.TurnEnded{Reason: harness.Completed}
	return true
}

// forget deletes the session of a one-shot turn, also after a cancelled one.
func (a *openCodeAPI) forget(session string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := a.do(ctx, http.MethodDelete, "/api/session/"+session, nil, nil); err != nil {
		log.Printf("opencode: delete one-shot session: %v", err)
	}
}
