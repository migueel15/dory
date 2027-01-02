package data

import (
	"context"
	"testing"
	"time"
)

func TestCaptainFieldsAndCrewThreads(t *testing.T) {
	ctx := context.Background()
	s := open(t)
	now := time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC).Format(time.RFC3339Nano)

	captain, err := s.Threads().Create(ctx, Thread{NodeID: s.log.Node(), Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	if captain.CaptainPromotedAt != nil || captain.CaptainStatus != "" || captain.CaptainID != nil {
		t.Fatalf("unexpected default captain fields: %+v", captain)
	}

	captain, err = s.PatchThread(ctx, captain.ID, Fields{
		"captain_promoted_at": now,
		"captain_status":      "active",
	})
	if err != nil {
		t.Fatal(err)
	}
	if captain.CaptainPromotedAt == nil || *captain.CaptainPromotedAt != now || captain.CaptainStatus != "active" {
		t.Fatalf("patched captain = %+v", captain)
	}

	// Assigned only (via captain_id)
	assignedOnly, err := s.Threads().Create(ctx, Thread{
		NodeID:    s.log.Node(),
		Provider:  "codex",
		CaptainID: &captain.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Child only (via parent_id)
	childOnly, err := s.Threads().Create(ctx, Thread{
		NodeID:   s.log.Node(),
		Provider: "codex",
		ParentID: &captain.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Both assigned and child: must appear only once in CrewThreads
	both, err := s.Threads().Create(ctx, Thread{
		NodeID:    s.log.Node(),
		Provider:  "codex",
		ParentID:  &captain.ID,
		CaptainID: &captain.ID,
	})
	if err != nil {
		t.Fatal(err)
	}

	assigned, err := s.AssignedCrewThreads(ctx, captain.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(assigned) != 2 {
		t.Fatalf("AssignedCrewThreads len = %d, want 2", len(assigned))
	}

	crew, err := s.CrewThreads(ctx, captain.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(crew) != 3 {
		t.Fatalf("CrewThreads len = %d, want 3", len(crew))
	}
	seen := make(map[string]bool, len(crew))
	for _, member := range crew {
		if seen[member.ID] {
			t.Fatalf("duplicate thread id %s in CrewThreads", member.ID)
		}
		seen[member.ID] = true
	}
	for _, want := range []string{assignedOnly.ID, childOnly.ID, both.ID} {
		if !seen[want] {
			t.Fatalf("missing thread id %s in CrewThreads", want)
		}
	}
}
