package outbox

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/localdb"
)

type sent struct{ node, kind, id, payload string }

type fakeSender struct {
	err  error
	sent []sent
}

func (f *fakeSender) Deliver(_ context.Context, node, kind, id string, payload json.RawMessage) error {
	if f.err != nil {
		return f.err
	}
	f.sent = append(f.sent, sent{node, kind, id, string(payload)})
	return nil
}

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func setup(t *testing.T) (*Outbox, *fakeSender, *clock) {
	t.Helper()
	db, err := localdb.Open(context.Background(), filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	f := &fakeSender{}
	o := New(db, f)
	c := &clock{time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)}
	o.now = c.now
	return o, f, c
}

func enqueue(t *testing.T, o *Outbox, kind string, payload any) string {
	t.Helper()
	id, err := o.Enqueue(t.Context(), "n1", kind, payload)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func flush(t *testing.T, o *Outbox) {
	t.Helper()
	if err := o.Flush(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func statusOf(t *testing.T, o *Outbox, id string) Delivery {
	t.Helper()
	all, err := o.List(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range all {
		if d.ID == id {
			return d
		}
	}
	t.Fatalf("delivery %s gone", id)
	return Delivery{}
}

func TestDeliversInCreationOrder(t *testing.T) {
	o, f, c := setup(t)
	a := enqueue(t, o, "delegation.complete", map[string]string{"n": "1"})
	c.t = c.t.Add(time.Millisecond)
	b := enqueue(t, o, "delegation.complete", map[string]string{"n": "2"})
	flush(t, o)
	if len(f.sent) != 2 || f.sent[0] != (sent{"n1", "delegation.complete", a, `{"n":"1"}`}) ||
		f.sent[1] != (sent{"n1", "delegation.complete", b, `{"n":"2"}`}) {
		t.Fatalf("sent %+v", f.sent)
	}
	if d := statusOf(t, o, a); d.Status != "delivered" || d.Attempts != 1 {
		t.Fatalf("%+v", d)
	}
	f.sent = nil
	flush(t, o)
	if len(f.sent) != 0 {
		t.Fatalf("delivered twice: %+v", f.sent)
	}
}

func TestRetriesWithBackoffAndKickBringsItForward(t *testing.T) {
	ctx := context.Background()
	o, f, _ := setup(t)
	f.err = errors.New("offline")
	id := enqueue(t, o, "k", 1)
	flush(t, o)
	d := statusOf(t, o, id)
	if d.Status != "pending" || d.Attempts != 1 || d.LastError != "offline" {
		t.Fatalf("%+v", d)
	}
	f.err = nil
	flush(t, o)
	if len(f.sent) != 0 {
		t.Fatalf("retried before its time: %+v", f.sent)
	}
	o.KickNode(ctx, "other")
	flush(t, o)
	if len(f.sent) != 0 {
		t.Fatal("kick of another node brought it forward")
	}
	o.KickNode(ctx, "n1")
	flush(t, o)
	if len(f.sent) != 1 {
		t.Fatalf("kick did not bring it forward: %+v", f.sent)
	}
	if d := statusOf(t, o, id); d.Status != "delivered" || d.Attempts != 2 {
		t.Fatalf("%+v", d)
	}
}

func TestBackoffGrowsUpToTenMinutes(t *testing.T) {
	for n, want := range map[int]time.Duration{1: 5 * time.Second, 2: 10 * time.Second, 5: 80 * time.Second, 9: 10 * time.Minute, 50: 10 * time.Minute} {
		for range 20 {
			if got := Backoff(n); got < want*8/10 || got > want*12/10 {
				t.Fatalf("Backoff(%d) = %v, want about %v", n, got, want)
			}
		}
	}
}

func TestFailedDelayAdvancesWithTheClock(t *testing.T) {
	o, f, c := setup(t)
	f.err = errors.New("offline")
	id := enqueue(t, o, "k", 1)
	flush(t, o)
	f.err = nil
	c.t = c.t.Add(time.Minute)
	flush(t, o)
	if len(f.sent) != 1 {
		t.Fatalf("not retried after the backoff: %+v", f.sent)
	}
	if statusOf(t, o, id).Status != "delivered" {
		t.Fatal("not delivered")
	}
}

func TestTransientFailureKeepsTheOrderOfTheNode(t *testing.T) {
	ctx := context.Background()
	o, f, c := setup(t)
	f.err = errors.New("offline")
	enqueue(t, o, "k", 1)
	c.t = c.t.Add(time.Millisecond)
	enqueue(t, o, "k", 2)
	flush(t, o)
	all, err := o.List(ctx, "pending")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 || all[0].Attempts != 1 || all[1].Attempts != 0 {
		t.Fatalf("second one was tried out of order: %+v", all)
	}
}

func TestPermanentErrorFailsAtOnceAndKeepsTheRow(t *testing.T) {
	o, f, _ := setup(t)
	f.err = Permanent(errors.New("invalid"))
	id := enqueue(t, o, "k", 1)
	flush(t, o)
	d := statusOf(t, o, id)
	if d.Status != "failed" || d.LastError != "invalid" || d.Attempts != 1 {
		t.Fatalf("%+v", d)
	}
}

func TestExpiresAfterSevenDaysAndPrunesDelivered(t *testing.T) {
	ctx := context.Background()
	o, f, c := setup(t)
	f.err = errors.New("offline")
	stuck := enqueue(t, o, "k", 1)
	flush(t, o)
	c.t = c.t.Add(7*24*time.Hour + time.Second)
	f.err = errors.New("still offline")
	flush(t, o)
	d := statusOf(t, o, stuck)
	if d.Status != "failed" || d.LastError != "expired after 7 days: offline" {
		t.Fatalf("%+v", d)
	}
	f.err = nil
	ok := enqueue(t, o, "k", 2)
	flush(t, o)
	if statusOf(t, o, ok).Status != "delivered" {
		t.Fatal("not delivered")
	}
	c.t = c.t.Add(25 * time.Hour)
	flush(t, o)
	all, err := o.List(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || all[0].ID != stuck {
		t.Fatalf("delivered row not pruned or failed one lost: %+v", all)
	}
}

func TestEnqueueTxCommitsWithTheTransaction(t *testing.T) {
	ctx := context.Background()
	o, f, _ := setup(t)
	enqueueTx := func() (*sql.Tx, string) {
		t.Helper()
		tx, err := o.db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		id, err := o.EnqueueTx(ctx, tx, "n1", "k", 1)
		if err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		return tx, id
	}
	tx, _ := enqueueTx()
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	flush(t, o)
	if len(f.sent) != 0 {
		t.Fatalf("rolled back delivery was sent: %+v", f.sent)
	}

	tx, id := enqueueTx()
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	flush(t, o)
	if len(f.sent) != 1 || f.sent[0].id != id {
		t.Fatalf("want committed delivery %s, got %+v", id, f.sent)
	}
}
