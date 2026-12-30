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
	return err == nil && time.Since(at) < fresh && nt.ReadAt == nil && nt.PresentedAt == nil && n.Mode(ctx, nt.Kind) == ModeAuto && !n.resolved(ctx, nt)
}

const (
	claimPath    = "/api/notices/claim"
	gather       = 2500 * time.Millisecond
	reservation  = 3500 * time.Millisecond
	pushBudget   = reservation - time.Second
	claimTimeout = 12 * time.Second
	// A stalled coordinator must leave room for a complete local round.
	forwardBudget = claimTimeout - gather - time.Second
)

func (n *Notifier) coordinator(ctx context.Context) string {
	if n.Forward == nil || n.PeerInfo == nil {
		return ""
	}
	key := n.CoordinatorKey()
	for _, raw := range n.PeerInfo(ctx) {
		var peer struct {
			Key string `json:"notice_coordinator"`
		}
		if json.Unmarshal(raw, &peer) == nil && len(peer.Key) > 1 && peer.Key < key {
			key = peer.Key
		}
	}
	if key == n.CoordinatorKey() {
		return ""
	}
	return key[1:]
}

func (n *Notifier) claim(ctx context.Context, o offer) bool {
	return n.pending(ctx, o.ID, false) && n.choose(ctx, o) && n.pending(ctx, o.ID, false)
}

func (n *Notifier) choose(ctx context.Context, o offer) bool {
	if node := n.coordinator(ctx); node != "" {
		var won bool
		peerCtx, cancel := context.WithTimeout(ctx, forwardBudget)
		err := n.Forward(peerCtx, node, http.MethodPost, claimPath, o, &won)
		cancel()
		if err == nil {
			return won
		}
	}
	return ctx.Err() == nil && n.reserve(ctx, o)
}

func (n *Notifier) reserve(ctx context.Context, o offer) bool {
	// Compare sampled ages, not arrival times: a slow round trip must not
	// turn an older action into a newer one. Reserve 0 and 1 for fallbacks.
	const idle = int64(5 * time.Minute / time.Millisecond)
	score := idle + 1 - o.Age
	switch o.Channel {
	case "android":
		score = 1
	case "push":
		score = 0
	case "focus", "desktop":
		if o.Age < 0 || o.Age >= idle {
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
	r, exists := n.rounds[o.ID]
	if exists && r == nil { // A direct receipt arrived ahead of replication.
		n.mu.Unlock()
		return false
	}
	if !exists {
		r = &round{done: make(chan struct{})}
		n.rounds[o.ID] = r
		time.AfterFunc(gather, func() { n.grant(o.ID, r) })
	}
	r.candidates = append(r.candidates, c)
	n.mu.Unlock()
	select {
	case <-ctx.Done():
		return false
	case <-r.done:
		return false
	case <-granted:
		return ctx.Err() == nil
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
	time.AfterFunc(reservation, func() { n.grant(id, r) })
}

func (n *Notifier) finish(id string) {
	n.mu.Lock()
	if r := n.rounds[id]; r != nil {
		close(r.done)
		delete(n.rounds, id)
	}
	n.mu.Unlock()
}

// Block late offers until the durable confirmation reaches this node.
// A nil round retains neither clients nor their contexts.
func (n *Notifier) receipt(id string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.rounds == nil {
		n.rounds = make(map[string]*round)
	}
	if r, found := n.rounds[id]; found {
		if r == nil {
			return
		}
		close(r.done)
	}
	n.rounds[id] = nil
	time.AfterFunc(fresh, func() {
		n.mu.Lock()
		delete(n.rounds, id)
		n.mu.Unlock()
	})
}

func (n *Notifier) presented(ctx context.Context, id string) error {
	_, err := n.store.Notices().Patch(ctx, id, data.Fields{"presented_at": time.Now().UTC().Format(time.RFC3339Nano)})
	if err != nil {
		return err
	}
	n.finish(id)
	// Release the other contenders directly instead of waiting for a full
	// replication cycle. The original patch remains the durable receipt.
	if node := n.coordinator(ctx); node != "" {
		ack, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		_ = n.Forward(ack, node, http.MethodPost, "/api/notices/"+id+"/presented", nil, nil)
	}
	return nil
}

func (n *Notifier) mountDispatch(mux *http.ServeMux) {
	mux.HandleFunc("POST "+claimPath, func(w http.ResponseWriter, r *http.Request) {
		var o offer
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&o) != nil || o.ID == "" {
			apperr.WriteHTTP(w, r, apperr.New(apperr.Invalid, "invalid notice offer"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), claimTimeout)
		defer cancel()
		var won bool
		if strings.HasPrefix(auth.Actor(ctx), "peer:") {
			won = n.reserve(ctx, o) && n.pending(ctx, o.ID, true)
		} else {
			won = n.claim(ctx, o)
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(won)
	})
	mux.HandleFunc("POST /api/notices/{id}/presented", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if strings.HasPrefix(auth.Actor(r.Context()), "peer:") {
			n.receipt(id)
		} else if err := n.presented(r.Context(), id); err != nil {
			apperr.WriteHTTP(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
