package app

import (
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func TestCaptainsSetAssignAndArchive(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	state := nodestate.New(db)
	rt := runtime.NewManager(db, store, "node-a", dir, state, nil)
	svc := &Threads{
		Store:    store,
		Runtime:  rt,
		Node:     "node-a",
		Settings: testSettings{},
	}

	makeThread := func(id string, mod func(*data.Thread)) data.Thread {
		t.Helper()
		th := data.Thread{
			ID:       id,
			NodeID:   "node-a",
			Title:    id,
			Kind:     "implement",
			Mode:     "code",
			Provider: "codex",
			Model:    "gpt-5",
		}
		if mod != nil {
			mod(&th)
		}
		got, err := rt.Register(ctx, th, dir, "")
		if err != nil {
			t.Fatal(err)
		}
		return got
	}

	cap1 := makeThread("cap-1", nil)
	worker := makeThread("worker-1", nil)
	parentID := "cap-1"
	makeThread("sub-1", func(th *data.Thread) { th.ParentID = &parentID })

	// Cannot assign to a non-captain.
	if _, err := svc.AssignCaptain(ctx, worker.ID, cap1.ID); err == nil {
		t.Fatal("expected error assigning to non-captain")
	}

	// Promote cap-1.
	promoted, err := svc.SetCaptain(ctx, cap1.ID, true)
	if err != nil {
		t.Fatalf("SetCaptain(true): %v", err)
	}
	if !runtime.IsCaptain(promoted) {
		t.Fatal("expected cap-1 to be a captain")
	}

	// Self-assignment rejected.
	if _, err := svc.AssignCaptain(ctx, cap1.ID, cap1.ID); err == nil {
		t.Fatal("expected error assigning captain to itself")
	}
	// Subagent assignment rejected.
	if _, err := svc.AssignCaptain(ctx, "sub-1", cap1.ID); err == nil {
		t.Fatal("expected error assigning subagent to captain")
	}

	// Assign worker-1 to cap-1.
	assigned, err := svc.AssignCaptain(ctx, worker.ID, cap1.ID)
	if err != nil {
		t.Fatalf("AssignCaptain: %v", err)
	}
	if assigned.CaptainID == nil || *assigned.CaptainID != cap1.ID {
		t.Fatalf("expected captain_id=%s, got %v", cap1.ID, assigned.CaptainID)
	}

	// Demote cap-1 releases worker-1.
	demoted, err := svc.SetCaptain(ctx, cap1.ID, false)
	if err != nil {
		t.Fatalf("SetCaptain(false): %v", err)
	}
	if runtime.IsCaptain(demoted) {
		t.Fatal("expected cap-1 to be demoted")
	}
	wAfter, err := store.Thread(ctx, worker.ID)
	if err != nil {
		t.Fatal(err)
	}
	if wAfter.CaptainID != nil {
		t.Fatalf("expected worker-1 captain_id to be nil after demotion, got %v", *wAfter.CaptainID)
	}

	// SetCaptainInstructions rejects non-captains.
	inst := "  Coordinate carefully.  "
	crewInst := "  Follow repo style.  "
	if _, err := svc.SetCaptainInstructions(ctx, cap1.ID, &inst, &crewInst); err == nil {
		t.Fatal("expected error setting instructions on non-captain")
	}

	// Re-promote, set instructions, re-assign, and ArchiveGroup archives assigned crew too.
	if _, err := svc.SetCaptain(ctx, cap1.ID, true); err != nil {
		t.Fatal(err)
	}
	updated, err := svc.SetCaptainInstructions(ctx, cap1.ID, &inst, &crewInst)
	if err != nil {
		t.Fatalf("SetCaptainInstructions: %v", err)
	}
	if updated.CaptainInstructions != "Coordinate carefully." || updated.CaptainCrewInstructions != "Follow repo style." {
		t.Fatalf("unexpected instructions: %q / %q", updated.CaptainInstructions, updated.CaptainCrewInstructions)
	}
	if _, err := svc.AssignCaptain(ctx, worker.ID, cap1.ID); err != nil {
		t.Fatal(err)
	}
	res, err := svc.ArchiveGroup(ctx, ArchiveGroupRequest{
		ThreadID:     cap1.ID,
		Scope:        ArchiveScopeThread,
		KeepWorktree: true,
	})
	if err != nil {
		t.Fatalf("ArchiveGroup: %v", err)
	}
	if len(res.Archived) < 2 {
		t.Fatalf("expected crew and captain to be archived, got %+v", res)
	}
}
