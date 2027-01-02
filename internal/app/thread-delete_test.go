package app

import (
	"context"
	"slices"
	"sync"
	"testing"

	"github.com/migueel15/dory/internal/data"
)

type deleteStore struct {
	ThreadStore
	mu      sync.Mutex
	threads map[string]data.Thread
	purged  []string
	onPurge func()
}

func (s *deleteStore) ThreadIncludingArchived(_ context.Context, id string) (data.Thread, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.threads[id]
	if !ok {
		return t, data.ErrNotFound
	}
	return t, nil
}

func (s *deleteStore) Thread(ctx context.Context, id string) (data.Thread, error) {
	return s.ThreadIncludingArchived(ctx, id)
}

func (s *deleteStore) ChildThreads(_ context.Context, parent string, includeArchived bool) ([]data.Thread, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []data.Thread
	for _, t := range s.threads {
		if t.ParentID != nil && *t.ParentID == parent && (includeArchived || t.ArchivedAt == nil) {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *deleteStore) AssignedCrewThreads(_ context.Context, captain string, includeArchived bool) ([]data.Thread, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []data.Thread
	for _, t := range s.threads {
		if t.CaptainID != nil && *t.CaptainID == captain && (includeArchived || t.ArchivedAt == nil) {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *deleteStore) SideThreads(_ context.Context, host string, includeArchived bool) ([]data.Thread, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []data.Thread
	for _, t := range s.threads {
		if t.SideOf != nil && *t.SideOf == host && (includeArchived || t.ArchivedAt == nil) {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *deleteStore) ArchiveThread(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.threads[id]
	if !ok {
		return data.ErrNotFound
	}
	now := "2026-01-01T00:00:00Z"
	t.ArchivedAt = &now
	s.threads[id] = t
	return nil
}

func (s *deleteStore) PurgeThreads(_ context.Context, ids []string) error {
	if s.onPurge != nil {
		s.onPurge()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.purged = append(s.purged, ids...)
	for _, id := range ids {
		delete(s.threads, id)
	}
	return nil
}

type deleteRuntime struct {
	ThreadRuntime
	mu      sync.Mutex
	removed []string
	closed  []string
	dropped []string
	purged  bool
}

func (r *deleteRuntime) Interrupt(context.Context, string) error { return nil }
func (r *deleteRuntime) CloseThread(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = append(r.closed, id)
}
func (r *deleteRuntime) DropSnapshots(_ context.Context, id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.dropped = append(r.dropped, id)
}
func (r *deleteRuntime) TrimArchivedEvents(context.Context, string) error { return nil }
func (r *deleteRuntime) Remove(_ context.Context, id string, force bool) error {
	if r.purged {
		panic("Remove called after PurgeThreads")
	}
	if !force {
		panic("Remove called without force on Delete")
	}
	r.removed = append(r.removed, id)
	return nil
}

type deleteSettings struct{}

func (deleteSettings) ThreadSettings() ThreadSettings { return ThreadSettings{} }

func makeDeleteTree() map[string]data.Thread {
	root, sub1, archived := "root", "sub1", "2026-01-01T00:00:00Z"
	return map[string]data.Thread{
		"root":       {ID: "root", NodeID: "local"},
		"sub1":       {ID: "sub1", NodeID: "local", ParentID: &root},
		"sub2":       {ID: "sub2", NodeID: "local", ParentID: &root, ArchivedAt: &archived},
		"sideRoot":   {ID: "sideRoot", NodeID: "local", SideOf: &root},
		"grandchild": {ID: "grandchild", NodeID: "local", ParentID: &sub1},
		"sideSub1":   {ID: "sideSub1", NodeID: "local", SideOf: &sub1},
	}
}

func TestDeleteCascadesTreeAndRemovesWorktrees(t *testing.T) {
	rt := &deleteRuntime{}
	store := &deleteStore{
		threads: makeDeleteTree(),
		onPurge: func() { rt.purged = true },
	}
	s := &Threads{Store: store, Runtime: rt, Settings: deleteSettings{}, Node: "local"}

	if err := s.Delete(t.Context(), "root", false); err != nil {
		t.Fatalf("Delete: %v", err)
	}

	slices.Sort(store.purged)
	wantPurged := []string{"grandchild", "root", "sideRoot", "sideSub1", "sub1", "sub2"}
	if !slices.Equal(store.purged, wantPurged) {
		t.Errorf("purged = %v, want %v", store.purged, wantPurged)
	}

	slices.Sort(rt.removed)
	wantRemoved := []string{"grandchild", "root", "sub1", "sub2"}
	if !slices.Equal(rt.removed, wantRemoved) {
		t.Errorf("removed worktrees = %v, want %v", rt.removed, wantRemoved)
	}
}

func TestDeleteKeepWorktree(t *testing.T) {
	rt := &deleteRuntime{}
	store := &deleteStore{threads: makeDeleteTree()}
	s := &Threads{Store: store, Runtime: rt, Settings: deleteSettings{}, Node: "local"}

	if err := s.Delete(t.Context(), "root", true); err != nil {
		t.Fatalf("Delete: %v", err)
	}

	slices.Sort(store.purged)
	wantPurged := []string{"grandchild", "root", "sideRoot", "sideSub1", "sub1", "sub2"}
	if !slices.Equal(store.purged, wantPurged) {
		t.Errorf("purged = %v, want %v", store.purged, wantPurged)
	}
	if len(rt.removed) != 0 {
		t.Errorf("expected no worktree removals when keepWorktree=true, got %v", rt.removed)
	}
}
