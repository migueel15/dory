package notify

import (
	"context"
	"encoding/json"
	"testing"
	"testing/synctest"
	"time"

	"github.com/migueel15/dory/internal/data"
)

// Shared examples with notice-visibility.test.ts.
func TestVisibleEventIDs(t *testing.T) {
	if eventID("thread.idle", "t", "at\x00m") != "9c8a3a8589a86603fd31b12a9cf4c8c5" ||
		eventID("thread.waiting", "t", "q") != "32d7c0d75a9975d607fdf31977359efb" {
		t.Fatal("event IDs no longer match the visible items")
	}
}

func TestOnePresenter(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		n := &Notifier{}
		winners := make(chan string, 4)
		join := func(channel string, age int64) {
			go func() {
				if n.reserve(t.Context(), offer{ID: "one", Channel: channel, Age: age}) {
					winners <- channel
				}
			}()
			synctest.Wait()
		}
		join("push", 0)
		join("android", 0)
		join("desktop", 100)
		time.Sleep(time.Second)
		join("focus", 500) // Older input, even if its offer arrived a second later.
		if got := <-winners; got != "desktop" {
			t.Fatalf("winner = %s", got)
		}
		n.receipt("one")
		if n.reserve(t.Context(), offer{ID: "one", Channel: "android"}) {
			t.Fatal("late offer won")
		}
		synctest.Wait()
		if len(winners) != 0 {
			t.Fatal("confirmed notice granted again")
		}
	})
}

func TestAbandonedDesktopFallsBackToAndroid(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		n := &Notifier{}
		if n.reserve(t.Context(), offer{ID: "one", Channel: "focus", Age: 300000}) {
			t.Fatal("idle window won")
		}
		phone := make(chan bool, 1)
		go func() { phone <- n.reserve(t.Context(), offer{ID: "one", Channel: "android"}) }()
		start := time.Now()
		if !n.reserve(t.Context(), offer{ID: "one", Channel: "desktop"}) {
			t.Fatal("missing desktop")
		}
		if !<-phone || time.Since(start) != gather+reservation {
			t.Fatal("incorrect fallback delay")
		}
		n.finish("one")
	})
}

func TestCoordinatorTimeoutLeavesTimeForLocalDelivery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		n := &Notifier{node: "z"}
		n.PeerInfo = func(context.Context) []json.RawMessage {
			return []json.RawMessage{json.RawMessage(`{"notice_coordinator":"0a"}`)}
		}
		forwarded := false
		n.Forward = func(ctx context.Context, node, method, path string, in, out any) error {
			forwarded = true
			<-ctx.Done()
			return ctx.Err()
		}
		ctx, cancel := context.WithTimeout(t.Context(), claimTimeout)
		defer cancel()
		if !n.choose(ctx, offer{ID: "one", Channel: "desktop"}) || !forwarded || ctx.Err() != nil {
			t.Fatal("stalled peer consumed the local round")
		}
		n.finish("one")
	})
}

func TestResolutionIsPerRequest(t *testing.T) {
	n, store := open(t)
	ctx := t.Context()
	thread, err := store.Threads().Create(ctx, data.Thread{NodeID: n.node, Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := n.db.ExecContext(ctx, `INSERT INTO thread_requests(id,thread_id,kind,created_at) VALUES ('open',?,'question','')`, thread.ID); err != nil {
		t.Fatal(err)
	}
	for _, req := range []string{"answered", "open"} {
		n.Emit(ctx, "thread.waiting", thread.ID, req, "", "/threads/"+thread.ID)
	}
	id := func(req string) string { return eventID("thread.waiting", thread.ID, req) }
	if n.pending(ctx, id("answered"), false) || !n.pending(ctx, id("open"), false) {
		t.Fatal("wrong request selected")
	}
	n.retireQuestions(thread.ID)
	for _, req := range []string{"answered", "open"} {
		nt, err := store.Notices().Get(ctx, id(req))
		if err != nil || (nt.ReadAt != nil) != (req == "answered") {
			t.Fatalf("%s: %+v %v", req, nt, err)
		}
	}
	if err := n.presented(ctx, id("open")); err != nil {
		t.Fatal(err)
	}
	nt, err := store.Notices().Get(ctx, id("open"))
	if err != nil || nt.ReadAt != nil || n.pending(ctx, nt.ID, false) {
		t.Fatal("presentation must suppress without reading")
	}
}
