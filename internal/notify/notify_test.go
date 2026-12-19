package notify

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func open(t *testing.T) (*Notifier, *data.Store) {
	t.Helper()
	ctx := context.Background()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	n, err := New(ctx, store, log.Node(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return n, store
}

func notices(t *testing.T, store *data.Store) []data.Notice {
	t.Helper()
	list, err := store.Notices().List(t.Context(), data.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func markRead(t *testing.T, store *data.Store, id, at string) {
	t.Helper()
	if _, err := store.Notices().Patch(t.Context(), id, data.Fields{"read_at": &at}); err != nil {
		t.Fatal(err)
	}
}

func TestEmitIsIdempotentAndKeepsReadState(t *testing.T) {
	ctx := context.Background()
	n, store := open(t)
	n.Emit(ctx, "plan.ready", "thread-1", "stamp", "Tarea", "/threads/1")
	n.Emit(ctx, "bogus", "thread-1", "stamp", "", "")
	list := notices(t, store)
	if len(list) != 1 || list[0].Title != "Plan listo para revisar" || list[0].ReadAt != nil {
		t.Fatalf("notices: %+v", list)
	}
	at := time.Now().UTC().Format(time.RFC3339Nano)
	markRead(t, store, list[0].ID, at)
	n.Emit(ctx, "plan.ready", "thread-1", "stamp", "Tarea", "/threads/1")
	list = notices(t, store)
	if len(list) != 1 || list[0].ReadAt == nil || *list[0].ReadAt != at {
		t.Fatalf("re-emit changed the notice: %+v", list)
	}
	n.Emit(ctx, "plan.ready", "thread-1", "other", "Tarea", "/threads/1")
	if list = notices(t, store); len(list) != 2 {
		t.Fatalf("a new event must add a notice: %d", len(list))
	}
}

func TestRetentionDeletesOldReadNotices(t *testing.T) {
	ctx := t.Context()
	n, store := open(t)
	n.Emit(ctx, "thread.idle", "a", "1", "", "")
	n.Emit(ctx, "thread.idle", "b", "1", "", "")
	list := notices(t, store)
	if len(list) != 2 {
		t.Fatalf("before retention: %+v", list)
	}
	unread := list[1].ID
	old := time.Now().Add(-31 * 24 * time.Hour).UTC().Format(time.RFC3339Nano)
	markRead(t, store, list[0].ID, old)
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { n.Run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	deadline := time.Now().Add(2 * time.Second)
	for {
		list = notices(t, store)
		if len(list) == 1 && list[0].ID == unread && list[0].ReadAt == nil {
			return
		}
		if len(list) != 2 || time.Now().After(deadline) {
			t.Fatalf("after retention: %+v", list)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestDeliveryCombinesLocalAndPeers(t *testing.T) {
	ctx := context.Background()
	n, _ := open(t)
	if d := n.Delivery(ctx); d.Focus || d.Open || d.Push {
		t.Fatalf("nothing open: %+v", d)
	}
	n.Beat("a", Open)
	if d := n.Delivery(ctx); d.Focus || !d.Open {
		t.Fatalf("open without focus: %+v", d)
	}
	n.PeerInfo = func(context.Context) []json.RawMessage {
		return []json.RawMessage{json.RawMessage(`{"presence":"focus","push":true}`)}
	}
	if d := n.Delivery(ctx); !d.Focus || !d.Push {
		t.Fatalf("a peer has the focus and push: %+v", d)
	}
	n.PeerInfo = nil
	n.Beat("a", Focus)
	if n.Presence() != Focus {
		t.Fatal("focus expected")
	}
	n.mu.Lock()
	n.beats["a"] = beat{Focus, time.Now().Add(-time.Minute)}
	n.mu.Unlock()
	if n.Presence() != Closed {
		t.Fatal("an expired heartbeat must close the interface")
	}
	n.Beat("a", Open)
	n.Beat("a", Closed)
	if n.Presence() != Closed {
		t.Fatal("closed beat must remove the interface")
	}
}

func TestSettingsMode(t *testing.T) {
	ctx := context.Background()
	n, store := open(t)
	if n.Mode(ctx, "thread.idle") != ModeAuto {
		t.Fatal("default must be automatic")
	}
	if _, err := store.Settings().Upsert(ctx, data.Setting{ID: settingPrefix + "thread.idle", Value: ModeOff}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Settings().Upsert(ctx, data.Setting{ID: settingPrefix + "plan.ready", Value: ModePush}); err != nil {
		t.Fatal(err)
	}
	n.Emit(ctx, "thread.idle", "t", "1", "", "")
	n.Emit(ctx, "plan.ready", "t", "1", "", "")
	list := notices(t, store)
	if len(list) != 1 || list[0].Kind != "plan.ready" || n.Mode(ctx, "plan.ready") != ModePush {
		t.Fatalf("a silenced kind must not create notices: %+v", list)
	}
}

func TestThreadStateNoticesUseActivity(t *testing.T) {
	ctx := context.Background()
	n, store := open(t)
	thread, err := store.Threads().Create(ctx, data.Thread{NodeID: n.node, Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"working", "idle", "working", "idle"} {
		if err := store.SetThreadState(ctx, thread.ID, status, ""); err != nil {
			t.Fatal(err)
		}
		n.ThreadState(thread.ID)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		list, err := store.Notices().List(ctx, data.Filter{Fields: map[string]any{"kind": "thread.idle"}})
		if err != nil {
			t.Fatal(err)
		}
		if len(list) == 2 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("each finished turn must produce its own notice")
}
