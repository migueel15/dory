package data

import (
	"testing"

	"github.com/migueel15/dory/internal/oplog"
)

func TestMarkNoticesRead(t *testing.T) {
	ctx := t.Context()
	storeA := open(t)
	storeB := open(t)

	for _, id := range []string{"n1", "n2", "n3"} {
		if _, err := storeA.Notices().Create(ctx, Notice{
			ID:    id,
			Kind:  "thread.idle",
			Title: "Aviso " + id,
			Body:  "cuerpo",
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Mark a subset.
	if err := storeA.MarkNoticesRead(ctx, []string{"n1"}); err != nil {
		t.Fatalf("MarkNoticesRead subset: %v", err)
	}
	n1, err := storeA.Notices().Get(ctx, "n1")
	if err != nil || n1.ReadAt == nil {
		t.Fatalf("n1 should be read, got %+v (err=%v)", n1, err)
	}
	n2, err := storeA.Notices().Get(ctx, "n2")
	if err != nil || n2.ReadAt != nil {
		t.Fatalf("n2 should remain unread, got %+v (err=%v)", n2, err)
	}

	// Unknown or already-read ids produce zero new ops.
	vecBefore, err := storeA.log.Vector(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := storeA.MarkNoticesRead(ctx, []string{"n1", "unknown"}); err != nil {
		t.Fatalf("MarkNoticesRead already-read/unknown: %v", err)
	}
	vecAfter, err := storeA.log.Vector(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if vecAfter[storeA.log.Node()] != vecBefore[storeA.log.Node()] {
		t.Fatalf("expected 0 new ops, seq went %d -> %d", vecBefore[storeA.log.Node()], vecAfter[storeA.log.Node()])
	}

	// Empty ids marks all remaining unread notices.
	if err := storeA.MarkNoticesRead(ctx, nil); err != nil {
		t.Fatalf("MarkNoticesRead all: %v", err)
	}
	for _, id := range []string{"n1", "n2", "n3"} {
		nt, err := storeA.Notices().Get(ctx, id)
		if err != nil || nt.ReadAt == nil {
			t.Fatalf("%s should be read, got %+v (err=%v)", id, nt, err)
		}
	}

	// Replicates to another node.
	ops, err := storeA.log.Since(ctx, oplog.Vector{}, oplog.BatchSize)
	if err != nil {
		t.Fatal(err)
	}
	if err := storeB.log.Apply(ctx, ops); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"n1", "n2", "n3"} {
		nt, err := storeB.Notices().Get(ctx, id)
		if err != nil || nt.ReadAt == nil {
			t.Fatalf("replicated %s should be read on node B, got %+v (err=%v)", id, nt, err)
		}
	}
}
