package runtime

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/nodestate"
)

// TitleModel is the provider and model that write the titles of new ideas.
// An empty provider means titles are not generated.
type TitleModel struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

// TitleModel returns the model chosen in the settings of this node.
func (m *Manager) TitleModel() TitleModel {
	var t TitleModel
	if _, err := m.state.Get(context.Background(), nodestate.KeyTitleModel, &t); err != nil {
		log.Printf("runtime: load title model: %v", err)
		return TitleModel{}
	}
	return t
}

// SetTitleModel saves the model that writes idea titles; an empty provider
// turns titling off.
func (m *Manager) SetTitleModel(t TitleModel) error {
	if t.Provider != "" {
		if _, ok := m.provider(t.Provider); !ok {
			return ErrProvider.Msgf("%s", t.Provider)
		}
	}
	return m.state.Put(context.Background(), nodestate.KeyTitleModel, t)
}

// OneShot runs a single turn outside any thread: neither Dory nor the harness
// keeps it, it runs in an empty temporary directory without the Dory MCP, and it returns the
// last answer of the agent. Cancelling ctx stops the harness.
func (m *Manager) OneShot(ctx context.Context, provider, model, prompt string) (string, error) {
	p, ok := m.provider(provider)
	if !ok || !m.Enabled(provider) {
		return "", ErrProvider.Msgf("%s", provider)
	}
	if m.oneShotQuotaBlocked(provider, model, time.Now().UTC()) {
		return "", ErrUsageLimit
	}
	dir, err := os.MkdirTemp("", harness.OneShotPrefix)
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	turn := Turn{RunID: newRunID(), Dir: dir, Text: prompt, Model: model, Lightweight: true}
	session, err := p.Start(ctx, turn)
	if err != nil {
		if isUsageLimitError(err.Error()) {
			m.recordOneShotQuotaHit(provider, model, time.Now().UTC())
			return "", fmt.Errorf("%w: %v", ErrUsageLimit, err)
		}
		return "", err
	}
	var answer, failure string
	messages := turnMessages{run: turn.RunID, items: map[string]Message{}}
	for e := range session.Events() {
		if msg, ok := messages.apply(e); ok && msg.Role == "assistant" {
			answer = msg.Text
		}
		switch e := e.(type) {
		case harness.RequestOpened:
			// Nobody can answer: stop the turn.
			failure = "the agent asked for input"
			cancel()
		case harness.TurnEnded:
			if msg := turnError(e); msg != "" {
				failure = msg
			}
		}
	}

	if ctx.Err() != nil && failure == "" {
		return "", ctx.Err()
	}
	if failure != "" {
		if isUsageLimitError(failure) {
			m.recordOneShotQuotaHit(provider, model, time.Now().UTC())
			return "", fmt.Errorf("%w: %s", ErrUsageLimit, failure)
		}
		return "", errors.New(failure)
	}
	m.clearOneShotQuotaKey(provider, model)
	return answer, nil
}

// SweepOneShots deletes the sessions that interrupted one-shot turns left in
// their harness, now and then every hour until ctx ends.
func (m *Manager) SweepOneShots(ctx context.Context) {
	if m.ProvidersLocked {
		return
	}
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		m.sweepOneShots(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (m *Manager) sweepOneShots(ctx context.Context) {
	for _, p := range m.registry.All() {
		id := p.Info().ID
		if p.Stale == nil || !m.Enabled(id) {
			continue
		}
		if err := p.Stale.ForgetStale(ctx); err != nil && ctx.Err() == nil {
			log.Printf("runtime: %s one-shot sessions: %v", id, err)
		}
	}
}
