package runtime

import (
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
)

func TestTrimArchivedEvents(t *testing.T) {
	ctx := t.Context()
	m, store := manager(t)
	p := scriptedProvider(m, 3)
	th, err := registerTestThread(ctx, m, data.Thread{Provider: p.id, Model: "haiku"})
	if err != nil {
		t.Fatal(err)
	}

	// Run two turns so there are multiple events and turn.ended entries.
	sendMessages(t, m, th.ID, "primero")
	receive(t, p.turns)
	end(receive(t, p.ends))
	settled(t, m, th.ID)

	sendMessages(t, m, th.ID, "segundo")
	receive(t, p.turns)
	end(receive(t, p.ends))
	settled(t, m, th.ID)

	// Emit one extra event after turn.ended so max(seq) != last turn.ended.
	m.emitJSON(ctx, th.ID, EventSettings, map[string]any{"pending": false})

	msgsBefore, err := m.Messages(ctx, th.ID)
	if err != nil {
		t.Fatal(err)
	}
	cutoffBefore, okBefore := m.importCutoff(ctx, th.ID)
	seqBefore := m.EventSeq(ctx, th.ID)
	if seqBefore < 4 {
		t.Fatalf("expected >= 4 events before trim, got %d", seqBefore)
	}

	// Non-archived thread must NOT be trimmed.
	if err := m.TrimArchivedEvents(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	var countBefore int
	if err := m.db.QueryRow(`SELECT COUNT(*) FROM thread_events WHERE thread_id = ?`, th.ID).Scan(&countBefore); err != nil {
		t.Fatal(err)
	}
	if countBefore != seqBefore {
		t.Fatalf("non-archived thread was trimmed: count=%d, seq=%d", countBefore, seqBefore)
	}

	// Archive and trim.
	if err := store.ArchiveThread(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.TrimArchivedEvents(ctx, th.ID); err != nil {
		t.Fatal(err)
	}

	var countAfter int
	if err := m.db.QueryRow(`SELECT COUNT(*) FROM thread_events WHERE thread_id = ?`, th.ID).Scan(&countAfter); err != nil {
		t.Fatal(err)
	}
	if countAfter > 2 || countAfter == 0 {
		t.Fatalf("expected 1..2 events after trim, got %d", countAfter)
	}

	// Idempotent: trimming again changes nothing.
	if err := m.TrimArchivedEvents(ctx, th.ID); err != nil {
		t.Fatal(err)
	}
	var countRepeat int
	if err := m.db.QueryRow(`SELECT COUNT(*) FROM thread_events WHERE thread_id = ?`, th.ID).Scan(&countRepeat); err != nil {
		t.Fatal(err)
	}
	if countRepeat != countAfter {
		t.Fatalf("repeat trim changed count %d -> %d", countAfter, countRepeat)
	}

	// Messages and importCutoff are preserved identically.
	msgsAfter, err := m.Messages(ctx, th.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgsAfter) != len(msgsBefore) {
		t.Fatalf("messages count changed: %d -> %d", len(msgsBefore), len(msgsAfter))
	}
	if cutoffAfter, okAfter := m.importCutoff(ctx, th.ID); okAfter != okBefore || !cutoffAfter.Equal(cutoffBefore) {
		t.Fatalf("importCutoff changed: (%v, %v) -> (%v, %v)", cutoffBefore, okBefore, cutoffAfter, okAfter)
	}

	// EventGap detects the gap for old `after`, and reports no gap at `seqBefore`.
	hasGap, maxSeq, err := m.EventGap(ctx, th.ID, 1)
	if err != nil || !hasGap || maxSeq != seqBefore {
		t.Fatalf("EventGap(after=1) = (%v, %d, %v), want (true, %d, nil)", hasGap, maxSeq, err, seqBefore)
	}
	hasGap, maxSeq, err = m.EventGap(ctx, th.ID, seqBefore)
	if err != nil || hasGap || maxSeq != seqBefore {
		t.Fatalf("EventGap(after=last) = (%v, %d, %v), want (false, %d, nil)", hasGap, maxSeq, err, seqBefore)
	}

	// Restoring and sending a new message continues seq numbering monotonically.
	if _, err := store.Threads().Patch(ctx, th.ID, data.Fields{"archived_at": nil}); err != nil {
		t.Fatal(err)
	}
	sendMessages(t, m, th.ID, "tercero")
	turn := receive(t, p.turns)
	if turn.Text != "tercero" {
		t.Fatalf("turn = %q, want tercero", turn.Text)
	}
	end(receive(t, p.ends))
	settled(t, m, th.ID)

	if seqNext := m.EventSeq(ctx, th.ID); seqNext <= seqBefore {
		t.Fatalf("seq did not advance after restore: %d <= %d", seqNext, seqBefore)
	}
	_ = time.Now()
}
