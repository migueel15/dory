package devnode

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func newTestWorktree(t *testing.T, root, name, branch string, protocol int) worktreeEntry {
	t.Helper()
	wtPath := filepath.Join(root, name)
	dir := filepath.Join(wtPath, "internal", "devnode")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if protocol >= 0 {
		content := "package devnode\n\nconst DevProtocol = " + string(rune('0'+protocol)) + "\n"
		if err := os.WriteFile(filepath.Join(dir, "hub-types.go"), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return worktreeEntry{
		ID:     InstanceID(wtPath),
		Name:   name,
		Path:   wtPath,
		Branch: branch,
	}
}

func doHubReq(h *Hub, method, target, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "http://127.0.0.1:7730"+target, strings.NewReader(body))
	req.Header.Set("X-Dory-Dev", "1")
	req.Host = "127.0.0.1:7730"
	rec := httptest.NewRecorder()
	h.Handler().ServeHTTP(rec, req)
	return rec
}

func TestHubRejectsBadHeaders(t *testing.T) {
	h, err := NewHub(HubConfig{
		StatePath: filepath.Join(t.TempDir(), "state.json"),
		ListWorktree: func(context.Context, string) ([]worktreeEntry, error) {
			return nil, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := h.Handler()

	cases := []struct {
		name   string
		host   string
		devHdr string
		origin string
	}{
		{"missing header", "127.0.0.1:7730", "", ""},
		{"wrong header", "127.0.0.1:7730", "0", ""},
		{"with origin", "127.0.0.1:7730", "1", "https://evil.example"},
		{"bad host", "evil.example:7730", "1", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://"+tc.host+"/v1/info", nil)
			req.Host = tc.host
			if tc.devHdr != "" {
				req.Header.Set("X-Dory-Dev", tc.devHdr)
			}
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("got status %d, want 403", rec.Code)
			}
			var resp hubErrorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatalf("invalid json: %v", err)
			}
			if resp.Error.Code != "forbidden" {
				t.Fatalf("got code %q, want forbidden", resp.Error.Code)
			}
		})
	}
}

func TestHubFiltersAndChangesCache(t *testing.T) {
	root := t.TempDir()
	wtA := newTestWorktree(t, root, "a", "feat/a", DevProtocol)
	wtB := newTestWorktree(t, root, "b", "feat/b", DevProtocol)
	wtC := newTestWorktree(t, root, "c", "feat/c", DevProtocol)

	var calcCalls atomic.Int32
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	h, err := NewHub(HubConfig{
		RepoRoot:  root,
		StatePath: filepath.Join(t.TempDir(), "state.json"),
		Now:       func() time.Time { return now },
		ListWorktree: func(context.Context, string) ([]worktreeEntry, error) {
			return []worktreeEntry{wtA, wtB, wtC}, nil
		},
		CalcChanges: func(_ context.Context, wtPath string) (HubChanges, error) {
			calcCalls.Add(1)
			return HubChanges{Mobile: wtPath == wtA.Path}, nil
		},
		DataDirFor: func(wtPath string) (string, error) {
			return filepath.Join(t.TempDir(), filepath.Base(wtPath)), nil
		},
		LoadInst: func(string) (Instance, error) { return Instance{}, os.ErrNotExist },
		IsAlive:  func(string, int) bool { return false },
	})
	if err != nil {
		t.Fatal(err)
	}

	// Unfiltered: returns all 3 without changes.
	rec := doHubReq(h, http.MethodGet, "/v1/worktrees", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var list struct {
		Worktrees []HubWorktree `json:"worktrees"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Worktrees) != 3 {
		t.Fatalf("got %d worktrees, want 3", len(list.Worktrees))
	}
	if calcCalls.Load() != 0 {
		t.Fatalf("expected 0 change calculations without filter, got %d", calcCalls.Load())
	}
	for _, wt := range list.Worktrees {
		if wt.Changes != nil {
			t.Fatalf("expected nil changes without filter for %s", wt.Name)
		}
	}

	// Filtered by name: returns A and B with changes.
	rec = doHubReq(h, http.MethodGet, "/v1/worktrees?name=a&name=b", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Worktrees) != 2 {
		t.Fatalf("got %d worktrees, want 2", len(list.Worktrees))
	}
	if calcCalls.Load() != 2 {
		t.Fatalf("got %d calc calls, want 2", calcCalls.Load())
	}
	if list.Worktrees[0].Changes == nil || !list.Worktrees[0].Changes.Mobile {
		t.Fatalf("expected mobile=true for a, got %+v", list.Worktrees[0].Changes)
	}

	// Cached within 10s.
	_ = doHubReq(h, http.MethodGet, "/v1/worktrees?branch=feat/a", "")
	if calcCalls.Load() != 2 {
		t.Fatalf("expected cached changes, got %d calls", calcCalls.Load())
	}

	// Expired after 10s.
	now = now.Add(11 * time.Second)
	_ = doHubReq(h, http.MethodGet, "/v1/worktrees?branch=feat/a", "")
	if calcCalls.Load() != 3 {
		t.Fatalf("expected recomputed changes after TTL, got %d calls", calcCalls.Load())
	}
}

func TestHubOutdatedBranch(t *testing.T) {
	root := t.TempDir()
	wtMissing := newTestWorktree(t, root, "missing", "feat/missing", -1)
	wtOld := newTestWorktree(t, root, "old", "feat/old", 0)

	h, err := NewHub(HubConfig{
		RepoRoot:  root,
		StatePath: filepath.Join(t.TempDir(), "state.json"),
		ListWorktree: func(context.Context, string) ([]worktreeEntry, error) {
			return []worktreeEntry{wtMissing, wtOld}, nil
		},
		LoadInst: func(string) (Instance, error) { return Instance{}, os.ErrNotExist },
		IsAlive:  func(string, int) bool { return false },
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, wt := range []worktreeEntry{wtMissing, wtOld} {
		rec := doHubReq(h, http.MethodPost, "/v1/worktrees/"+wt.ID+"/open", "")
		if rec.Code != http.StatusConflict {
			t.Fatalf("%s: got status %d, want 409", wt.Name, rec.Code)
		}
		var resp hubErrorResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Error.Code != "outdated" || resp.Error.Message != "Actualiza la rama con main" {
			t.Fatalf("%s: got %+v", wt.Name, resp.Error)
		}
	}
}

func TestHubDoubleOpenStartsOnce(t *testing.T) {
	root := t.TempDir()
	wt := newTestWorktree(t, root, "one", "feat/one", DevProtocol)
	var starts atomic.Int32
	startedCh := make(chan struct{})
	releaseCh := make(chan struct{})

	h, err := NewHub(HubConfig{
		RepoRoot:  root,
		StatePath: filepath.Join(t.TempDir(), "state.json"),
		ListWorktree: func(context.Context, string) ([]worktreeEntry, error) {
			return []worktreeEntry{wt}, nil
		},
		MemAvailable: func() (int64, error) { return 4 * 1024 * 1024 * 1024, nil },
		DataDirFor:   func(string) (string, error) { return t.TempDir(), nil },
		LoadInst:     func(string) (Instance, error) { return Instance{}, os.ErrNotExist },
		IsAlive:      func(string, int) bool { return false },
		StartEnv: func(worktreeEntry, string) (<-chan error, error) {
			starts.Add(1)
			close(startedCh)
			<-releaseCh
			return nil, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	wg.Add(2)
	var rec1, rec2 *httptest.ResponseRecorder
	go func() {
		defer wg.Done()
		rec1 = doHubReq(h, http.MethodPost, "/v1/worktrees/"+wt.ID+"/open", "")
	}()
	<-startedCh
	go func() {
		defer wg.Done()
		rec2 = doHubReq(h, http.MethodPost, "/v1/worktrees/"+wt.ID+"/open", "")
	}()
	time.Sleep(20 * time.Millisecond)
	close(releaseCh)
	wg.Wait()

	if rec1.Code != http.StatusAccepted || rec2.Code != http.StatusAccepted {
		t.Fatalf("got statuses %d and %d, want 202 and 202", rec1.Code, rec2.Code)
	}
	if starts.Load() != 1 {
		t.Fatalf("StartEnv called %d times, want 1", starts.Load())
	}
}

func TestHubLowMemoryReturnsRunning(t *testing.T) {
	root := t.TempDir()
	wtRun := newTestWorktree(t, root, "run", "feat/run", DevProtocol)
	wtNew := newTestWorktree(t, root, "new", "feat/new", DevProtocol)

	h, err := NewHub(HubConfig{
		RepoRoot:  root,
		StatePath: filepath.Join(t.TempDir(), "state.json"),
		ListWorktree: func(context.Context, string) ([]worktreeEntry, error) {
			return []worktreeEntry{wtRun, wtNew}, nil
		},
		MemAvailable: func() (int64, error) { return 500 * 1024 * 1024, nil },
		DataDirFor: func(wtPath string) (string, error) {
			return filepath.Join(root, "data-"+filepath.Base(wtPath)), nil
		},
		LoadInst: func(dataDir string) (Instance, error) {
			if strings.HasSuffix(dataDir, "data-run") {
				return Instance{Status: StatusReady, SupervisorPID: 123}, nil
			}
			return Instance{}, os.ErrNotExist
		},
		IsAlive: func(_ string, pid int) bool { return pid == 123 },
	})
	if err != nil {
		t.Fatal(err)
	}

	rec := doHubReq(h, http.MethodPost, "/v1/worktrees/"+wtNew.ID+"/open", "")
	if rec.Code != http.StatusInsufficientStorage {
		t.Fatalf("got status %d, want 507", rec.Code)
	}
	var resp hubErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Error.Code != "low_memory" {
		t.Fatalf("got code %q, want low_memory", resp.Error.Code)
	}
	if len(resp.Error.Running) != 1 || resp.Error.Running[0].ID != wtRun.ID {
		t.Fatalf("got running %+v, want [%s]", resp.Error.Running, wtRun.ID)
	}
}

func TestHubReapIdleAndAgentUntouched(t *testing.T) {
	root := t.TempDir()
	wtHub := newTestWorktree(t, root, "hubwt", "feat/hub", DevProtocol)
	wtAgent := newTestWorktree(t, root, "agentwt", "feat/agent", DevProtocol)

	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	var stopped []string
	started := false

	h, err := NewHub(HubConfig{
		RepoRoot:  root,
		StatePath: filepath.Join(t.TempDir(), "state.json"),
		Now:       func() time.Time { return now },
		ListWorktree: func(context.Context, string) ([]worktreeEntry, error) {
			return []worktreeEntry{wtHub, wtAgent}, nil
		},
		MemAvailable: func() (int64, error) { return 4 * 1024 * 1024 * 1024, nil },
		DataDirFor:   func(string) (string, error) { return t.TempDir(), nil },
		LoadInst:     func(string) (Instance, error) { return Instance{}, nil },
		IsAlive:      func(string, int) bool { return started },
		StartEnv: func(worktreeEntry, string) (<-chan error, error) {
			started = true
			return nil, nil
		},
		StopEnv: func(wt worktreeEntry, _ string) error {
			stopped = append(stopped, wt.ID)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Open wtHub via hub; wtAgent is not started by hub.
	rec := doHubReq(h, http.MethodPost, "/v1/worktrees/"+wtHub.ID+"/open", "")
	if rec.Code != http.StatusAccepted {
		t.Fatalf("open status=%d", rec.Code)
	}

	// At 9 minutes, nothing stops.
	now = now.Add(9 * time.Minute)
	h.ReapIdle(context.Background())
	if len(stopped) != 0 {
		t.Fatalf("expected no stops at 9m, got %v", stopped)
	}

	// Keepalive resets the timer.
	rec = doHubReq(h, http.MethodPost, "/v1/worktrees/"+wtHub.ID+"/keepalive", "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("keepalive status=%d", rec.Code)
	}

	// 9 minutes after keepalive, still running.
	now = now.Add(9 * time.Minute)
	h.ReapIdle(context.Background())
	if len(stopped) != 0 {
		t.Fatalf("expected no stops 9m after keepalive, got %v", stopped)
	}

	// 10 minutes after keepalive, wtHub stops and wtAgent is untouched.
	now = now.Add(1 * time.Minute)
	h.ReapIdle(context.Background())
	if len(stopped) != 1 || stopped[0] != wtHub.ID {
		t.Fatalf("got stopped=%v, want [%s]", stopped, wtHub.ID)
	}
}
