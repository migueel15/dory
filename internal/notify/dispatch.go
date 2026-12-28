package notify

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
)

// Only clients that can present this particular notice compete. The age of
// the last input is relative so the clients need not share a wall clock.
type offer struct {
	ID      string `json:"id"`
	Channel string `json:"channel"`
	Age     int64  `json:"age_ms"`
}

type candidate struct {
	ctx     context.Context
	score   int64
	focused bool
	granted chan struct{}
}

type round struct {
	candidates []*candidate
	done       chan struct{}
}

// Prefer a service node over a desktop. The same connected set elects the
// same coordinator even when the thread and the phone use different nodes.
func (n *Notifier) CoordinatorKey() string {
	if os.Getenv("DORY_DESKTOP_CORE") == "1" {
		return "1" + n.node
	}
	return "0" + n.node
}

func (n *Notifier) pending(ctx context.Context, id string, remote bool) bool {
	nt, err := n.store.Notices().Get(ctx, id)
	// A peer can receive an offer just before the replicated creation.
	if err != nil {
		return remote && errors.Is(err, data.ErrNotFound)
	}
	at, err := time.Parse(time.RFC3339Nano, nt.CreatedAt)
	return err == nil && time.Since(at) < fresh && nt.ReadAt == nil && nt.PresentedAt == nil && n.Mode(ctx, nt.Kind) == ModeAuto
}

const claimPath = "/api/notices/claim"

func (n *Notifier) claim(ctx context.Context, o offer) bool {
	if !n.pending(ctx, o.ID, false) {
		return false
	}
	if n.Forward != nil && n.PeerInfo != nil {
		key := n.CoordinatorKey()
		for _, raw := range n.PeerInfo(ctx) {
			var peer struct {
				Key string `json:"notice_coordinator"`
			}
			if json.Unmarshal(raw, &peer) == nil && len(peer.Key) > 1 && peer.Key < key {
				key = peer.Key
			}
		}
		if key != n.CoordinatorKey() {
			var won bool
			if err := n.Forward(ctx, key[1:], http.MethodPost, claimPath, o, &won); err == nil {
				return won && n.pending(ctx, o.ID, false)
			}
		}
	}
	return n.compete(ctx, o, false)
}

// Hold the winning slot until presentation replicates. If a window closes
// or loses permission, the next waiting candidate gets a chance.
func (n *Notifier) compete(ctx context.Context, o offer, remote bool) bool {
	score := time.Now().UnixMilli() - o.Age
	switch o.Channel {
	case "android":
		score = 1
	case "push":
		score = 0
	case "focus", "desktop":
		if o.Age < 0 || o.Age >= (5*time.Minute).Milliseconds() {
			return false
		}
	default:
		return false
	}
	granted := make(chan struct{})
	c := &candidate{ctx: ctx, score: score, focused: o.Channel == "focus", granted: granted}
	n.mu.Lock()
	if n.rounds == nil {
		n.rounds = make(map[string]*round)
	}
	r := n.rounds[o.ID]
	if r == nil {
		r = &round{done: make(chan struct{})}
		n.rounds[o.ID] = r
		time.AfterFunc(2500*time.Millisecond, func() { n.grant(o.ID, r) })
	}
	r.candidates = append(r.candidates, c)
	n.mu.Unlock()
	select {
	case <-ctx.Done():
		return false
	case <-r.done:
		return false
	case <-granted:
		return ctx.Err() == nil && n.pending(ctx, o.ID, remote)
	}
}

// A single timer per notice also releases abandoned reservations. A confirmed
// read or presentation closes the round early, including on the other nodes.
func (n *Notifier) grant(id string, r *round) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.rounds[id] != r {
		return
	}
	var best *candidate
	for _, c := range r.candidates {
		if c.ctx.Err() != nil || c.granted == nil {
			continue
		}
		if best == nil || c.score > best.score || c.score == best.score && c.focused && !best.focused {
			best = c
		}
	}
	if best == nil {
		delete(n.rounds, id)
		close(r.done)
		return
	}
	close(best.granted)
	best.granted = nil
	time.AfterFunc(3500*time.Millisecond, func() { n.grant(id, r) })
}

func (n *Notifier) finish(id string) {
	n.mu.Lock()
	if r := n.rounds[id]; r != nil {
		close(r.done)
		delete(n.rounds, id)
	}
	n.mu.Unlock()
}

func (n *Notifier) presented(ctx context.Context, id string) error {
	_, err := n.store.Notices().Patch(ctx, id, data.Fields{"presented_at": time.Now().UTC().Format(time.RFC3339Nano)})
	return err
}

func (n *Notifier) mountDispatch(mux *http.ServeMux) {
	mux.HandleFunc("POST "+claimPath, func(w http.ResponseWriter, r *http.Request) {
		var o offer
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&o) != nil || o.ID == "" {
			apperr.WriteHTTP(w, r, apperr.New(apperr.Invalid, "invalid notice offer"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		var won bool
		if strings.HasPrefix(auth.Actor(ctx), "peer:") {
			won = n.compete(ctx, o, true)
		} else {
			won = n.claim(ctx, o)
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(won)
	})
	mux.HandleFunc("POST /api/notices/{id}/presented", func(w http.ResponseWriter, r *http.Request) {
		if err := n.presented(r.Context(), r.PathValue("id")); err != nil {
			apperr.WriteHTTP(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
