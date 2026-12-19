package runtime

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/pressly/goose/v3"
)

func eventThread(t *testing.T) (*Manager, string) {
	t.Helper()
	m, store := manager(t)
	th, err := store.Threads().Create(context.Background(), data.Thread{NodeID: m.node, Provider: "claude", Title: "x"})
	if err != nil {
		t.Fatal(err)
	}
	return m, th.ID
}

func TestEventSeqIsMonotonicWithoutGapsUnderConcurrency(t *testing.T) {
	ctx := context.Background()
	m, id := eventThread(t)
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%2 == 0 {
				m.save(ctx, Message{ID: fmt.Sprintf("m%d", i), ThreadID: id, Role: "assistant", Text: "x"})
			} else {
				m.emitJSON(ctx, id, EventQueueChanged, map[string]int{"n": i})
			}
		}()
	}
	wg.Wait()
	events, err := m.EventsAfter(ctx, id, 0, 100)
	if err != nil || len(events) != 40 {
		t.Fatalf("events = %d, err = %v", len(events), err)
	}
	for i, e := range events {
		if e.Seq != i+1 {
			t.Fatalf("event %d has seq %d", i, e.Seq)
		}
	}
}

func TestEventsAfterReturnsOnlyWhatIsMissing(t *testing.T) {
	ctx := context.Background()
	m, id := eventThread(t)
	for i := range 5 {
		m.save(ctx, Message{ID: fmt.Sprintf("m%d", i), ThreadID: id, Role: "user", Text: "x"})
	}
	events, _ := m.EventsAfter(ctx, id, 3, 100)
	if len(events) != 2 || events[0].Seq != 4 || events[1].Seq != 5 || events[0].Type != EventItemCompleted {
		t.Fatalf("events = %+v", events)
	}
	var msg Message
	if json.Unmarshal(events[0].Payload, &msg) != nil || msg.ID != "m3" {
		t.Fatalf("payload = %s", events[0].Payload)
	}
}

func TestStreamingTextRecordsOnlyItsStartAndEnd(t *testing.T) {
	ctx := context.Background()
	m, id := eventThread(t)
	msg := Message{ID: "a", ThreadID: id, Role: "assistant", Text: "ho", Streaming: true}
	m.persist(ctx, &msg, EventItemStarted, "")
	msg.Text = "hola"
	m.persist(ctx, &msg, "", "") // a checkpoint: projection only
	msg.Streaming = false
	m.save(ctx, msg)
	events, _ := m.EventsAfter(ctx, id, 0, 10)
	if len(events) != 2 || events[0].Type != EventItemStarted || events[1].Type != EventItemCompleted {
		t.Fatalf("events = %+v", events)
	}
}

func TestSlowSubscriberIsClosedAndCanResume(t *testing.T) {
	ctx := context.Background()
	m, id := eventThread(t)
	live, slow, stop := m.SubscribeEvents(id)
	defer stop()
	for i := range 600 {
		m.emitJSON(ctx, id, EventQueueChanged, map[string]int{"n": i})
	}
	if !slow() {
		t.Fatal("subscriber not marked slow")
	}
	got := len(live)
	if got != 512 {
		t.Fatalf("buffered events = %d, want 512", got)
	}
	for i := range got {
		if e := <-live; e.Seq != i+1 {
			t.Fatalf("live seq %d, want %d", e.Seq, i+1)
		}
	}
	select {
	case _, ok := <-live:
		if ok {
			t.Fatal("unexpected extra event")
		}
	default:
		t.Fatal("slow subscription still open")
	}
	// Nothing durable is lost: the record holds all of it.
	rest, _ := m.EventsAfter(ctx, id, got, 1000)
	if len(rest) != 600-got || rest[0].Seq != got+1 {
		t.Fatalf("rest = %d", len(rest))
	}
}

func TestClearIsRecordedAsMarker(t *testing.T) {
	ctx := context.Background()
	m, id := eventThread(t)
	m.save(ctx, Message{ID: "c", ThreadID: id, Role: "clear", Text: "Contexto limpiado"})
	events, _ := m.EventsAfter(ctx, id, 0, 10)
	if len(events) != 1 || events[0].Type != EventMarker {
		t.Fatalf("events = %+v", events)
	}
}

func TestMigrationBackfillsEventsForExistingMessages(t *testing.T) {
	ctx := t.Context()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	migrations, err := goose.NewProvider(goose.DialectSQLite3, db, os.DirFS("../localdb/migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.UpTo(ctx, 30); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO threads(id,node_id,provider,created_at,updated_at)
		VALUES ('t','local','claude','x','x');
		INSERT INTO thread_messages(id,thread_id,role,text,created_at,updated_at) VALUES
		('old','t','user','hi','x','x'), ('clear','t','clear','','y','y')`); err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.UpTo(ctx, 31); err != nil {
		t.Fatal(err)
	}

	m := &Manager{db: db}
	events, err := m.EventsAfter(ctx, "t", 0, 10)
	if err != nil || len(events) != 2 || m.EventSeq(ctx, "t") != 2 ||
		events[0].Seq != 1 || events[0].Type != EventItemCompleted || events[0].ItemID != "old" ||
		events[1].Seq != 2 || events[1].Type != EventMarker || events[1].ItemID != "clear" {
		t.Fatalf("backfilled events = %+v, err = %v", events, err)
	}
	var msg Message
	if err := json.Unmarshal(events[0].Payload, &msg); err != nil || msg.Text != "hi" || msg.Role != "user" {
		t.Fatalf("legacy message = %+v, err = %v", msg, err)
	}
}

// A client that connects while a text is being written gets it whole, and
// every fragment says where the text ends, counted as JavaScript does.
func TestWritingGivesTheWholeTextToNewClients(t *testing.T) {
	m, _ := manager(t)
	events, _, stop := m.SubscribeEvents("t1")
	defer stop()
	msg := Message{ID: "i1", ThreadID: "t1", Role: "assistant", Text: "Hola 👋"}
	m.liveText(msg, "👋", false)
	var p struct {
		Text    string `json:"text"`
		Replace bool   `json:"replace"`
		End     int    `json:"end"`
	}
	if err := json.Unmarshal(receive(t, events).Payload, &p); err != nil {
		t.Fatal(err)
	}
	if p.Text != "👋" || p.Replace || p.End != 7 {
		t.Fatalf("fragment = %+v", p)
	}
	w := m.Writing("t1")
	if len(w) != 1 {
		t.Fatalf("writing = %+v", w)
	}
	p.End = 0
	if err := json.Unmarshal(w[0].Payload, &p); err != nil {
		t.Fatal(err)
	}
	if p.Text != "Hola 👋" || !p.Replace || p.End != 7 {
		t.Fatalf("whole text = %+v", p)
	}
	m.doneWriting("t1", "i1")
	if w := m.Writing("t1"); len(w) != 0 {
		t.Fatalf("writing after done = %+v", w)
	}
}
