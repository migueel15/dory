package app

import (
	"context"
	"slices"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

type batchStore struct {
	ThreadStore
	threads map[string]data.Thread
}

func (s *batchStore) ThreadIncludingArchived(_ context.Context, id string) (data.Thread, error) {
	t, ok := s.threads[id]
	if !ok {
		return t, data.ErrNotFound
	}
	return t, nil
}

func (s *batchStore) Thread(ctx context.Context, id string) (data.Thread, error) {
	return s.ThreadIncludingArchived(ctx, id)
}

func (s *batchStore) ChildThreads(_ context.Context, parent string, _ bool) ([]data.Thread, error) {
	var out []data.Thread
	for _, t := range s.threads {
		if t.ParentID != nil && *t.ParentID == parent {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *batchStore) AssignedCrewThreads(_ context.Context, captain string, _ bool) ([]data.Thread, error) {
	var out []data.Thread
	for _, t := range s.threads {
		if t.CaptainID != nil && *t.CaptainID == captain {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *batchStore) CrewThreads(ctx context.Context, captain string, includeArchived bool) ([]data.Thread, error) {
	children, err := s.ChildThreads(ctx, captain, includeArchived)
	if err != nil {
		return nil, err
	}
	assigned, err := s.AssignedCrewThreads(ctx, captain, includeArchived)
	if err != nil {
		return nil, err
	}
	return append(children, assigned...), nil
}

type batchRuntime struct{ ThreadRuntime }

func (batchRuntime) Running(string) bool                                         { return false }
func (batchRuntime) CancelOpenDelegations(context.Context, string, string) error { return nil }

// batchPeer is only called from one queue per node; calls are split by node.
type batchPeer struct {
	PeerClient
	up, down []string
}

func (p *batchPeer) ArchiveThread(_ context.Context, node, id string, _ bool) error {
	if node == "down" {
		p.down = append(p.down, id)
		return apperr.New(apperr.Unreachable, "the environment is not reachable")
	}
	p.up = append(p.up, id)
	return nil
}

func TestArchiveBatch(t *testing.T) {
	now, parent := "2026-01-01T00:00:00Z", "parent"
	store := &batchStore{threads: map[string]data.Thread{}}
	for _, th := range []data.Thread{
		{ID: "parent", NodeID: "up"},
		{ID: "child", NodeID: "up", ParentID: &parent},
		{ID: "old", NodeID: "up", ArchivedAt: &now},
		{ID: "busy", NodeID: "up", Status: "working"},
		{ID: "off1", NodeID: "down"},
		{ID: "off2", NodeID: "down"},
	} {
		store.threads[th.ID] = th
	}
	peer := &batchPeer{}
	s := &Threads{Store: store, Runtime: batchRuntime{}, Peers: peer, Node: "local"}
	res := s.ArchiveBatch(t.Context(), []string{"child", "off1", "off2", "busy", "missing", "old", "parent", "parent"})

	slices.Sort(res.Archived)
	if !slices.Equal(res.Archived, []string{"child", "parent"}) || !slices.Equal(peer.up, []string{"child", "parent"}) {
		t.Errorf("archived %v, calls %v", res.Archived, peer.up)
	}
	skipped := map[string]string{}
	for _, sk := range res.Skipped {
		skipped[sk.ThreadID] = sk.Reason
	}
	if len(res.Skipped) != 2 || skipped["busy"] != ArchiveSkipActive || skipped["old"] != ArchiveSkipArchived {
		t.Errorf("skipped %+v", res.Skipped)
	}
	var failed []string
	for _, f := range res.Failed {
		failed = append(failed, f.ThreadID)
		if f.Error == "" {
			t.Errorf("%s failed without a reason", f.ThreadID)
		}
	}
	slices.Sort(failed)
	if !slices.Equal(failed, []string{"missing", "off1", "off2"}) {
		t.Errorf("failed %v", failed)
	}
	if len(peer.down) != 1 {
		t.Errorf("the unreachable node was tried %d times: %v", len(peer.down), peer.down)
	}
}
