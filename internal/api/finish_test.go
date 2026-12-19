package api

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func newFinishServer(t *testing.T, settings Settings) (*Server, string) {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	state := nodestate.New(db)
	s := &Server{Store: store, Node: Node{ID: log.Node()}, Settings: NewSettingsStore(state, settings)}
	s.Runtime = runtime.NewManager(db, store, log.Node(), dir, state, nil)
	s.Threads = &app.Threads{Store: store, Runtime: s.Runtime, Settings: s.Settings, Node: s.Node.ID}
	s.Tasks = &app.Tasks{Store: store, Threads: s.Threads, Node: s.Node.ID, ArchiveOnFinish: func() bool { return s.Settings.Get().ArchiveThreadsOnFinish }}
	return s, dir
}

func TestSaveTaskStage(t *testing.T) {
	ctx := context.Background()
	s, _ := newFinishServer(t, Settings{})
	task, err := s.Store.Tasks().Create(ctx, data.Task{Title: "a"})
	if err != nil {
		t.Fatal(err)
	}
	task.Stage = "done"
	if out, err := s.Tasks.Patch(ctx, task.ID, nil, data.Fields{"stage": task.Stage}); err != nil || out.Stage != "done" {
		t.Fatalf("sin pull request: %v %+v", err, out)
	}
	task.Stage = "bogus"
	if _, err := s.Tasks.Patch(ctx, task.ID, nil, data.Fields{"stage": task.Stage}); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("stage inválido: %v", err)
	}
	// Con una pull request sin estado conocido se rechaza.
	n := int64(3)
	task.Stage, task.PRNumber = "inbox", &n
	if _, err := s.Store.Tasks().Patch(ctx, task.ID, data.Fields{"stage": task.Stage, "pr_number": task.PRNumber}); err != nil {
		t.Fatal(err)
	}
	task.Stage = "done"
	if _, err := s.Tasks.Patch(ctx, task.ID, nil, data.Fields{"stage": task.Stage}); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("con pull request: %v", err)
	}
}

func addThread(t *testing.T, s *Server, task data.Task, worktree string) data.Thread {
	t.Helper()
	ctx := context.Background()
	th, err := s.Store.Threads().Create(ctx, data.Thread{NodeID: s.Node.ID, TaskID: &task.ID, Provider: "claude", Title: "h", Status: "idle"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.LocalDB().ExecContext(ctx, `INSERT INTO thread_runtime(thread_id, worktree_path) VALUES (?, ?)`, th.ID, worktree); err != nil {
		t.Fatal(err)
	}
	return th
}

func archived(t *testing.T, s *Server, id string) bool {
	t.Helper()
	th, err := s.Store.ThreadIncludingArchived(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	// An archived thread still exists but disappears from ordinary reads.
	_, err = s.Store.Threads().Get(t.Context(), id)
	if th.ArchivedAt != nil {
		if !errors.Is(err, data.ErrNotFound) {
			t.Fatalf("Get archived thread %s: %v", id, err)
		}
		return true
	}
	if err != nil {
		t.Fatal(err)
	}
	return false
}

func TestFinishTask(t *testing.T) {
	ctx := context.Background()
	for _, on := range []bool{false, true} {
		s, _ := newFinishServer(t, Settings{ArchiveThreadsOnFinish: on})
		task, err := s.Store.Tasks().Create(ctx, data.Task{Title: "a"})
		if err != nil {
			t.Fatal(err)
		}
		th := addThread(t, s, task, "")
		task.Stage = "done"
		if _, err := s.Tasks.Patch(ctx, task.ID, nil, data.Fields{"stage": task.Stage}); err != nil {
			t.Fatal(err)
		}
		// A task stage alone never triggers archival.
		if got := archived(t, s, th.ID); got {
			t.Errorf("opción %v: archivado = %v, expected false", on, got)
		}
		s.Tasks.Finish(ctx)
		if got := archived(t, s, th.ID); got {
			t.Errorf("opción %v tras repetir: archivado = %v, expected false", on, got)
		}
	}
}

func git(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=a@b.c", "-c", "user.name=t"}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v %s", args, err, out)
	}
}

// Observe the real removal, including attempts that leave the directory intact.
type removalObserver struct {
	app.ThreadRuntime
	done chan removalResult
}

type removalResult struct {
	id  string
	err error
}

func (r removalObserver) Remove(ctx context.Context, id string, force bool) error {
	err := r.ThreadRuntime.Remove(ctx, id, force)
	r.done <- removalResult{id, err}
	return err
}

func TestArchiveRemovesWorktree(t *testing.T) {
	ctx := context.Background()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	s, dir := newFinishServer(t, Settings{ArchiveThreadsOnFinish: true, Worktrees: WorktreeSettings{RemoveOnArchive: true}})
	repo := filepath.Join(dir, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "commit", "-q", "--allow-empty", "-m", "init")
	task, err := s.Store.Tasks().Create(ctx, data.Task{Title: "a"})
	if err != nil {
		t.Fatal(err)
	}
	mk := func(t *testing.T, name string) (data.Thread, string) {
		t.Helper()
		wt := filepath.Join(dir, "worktrees", name)
		git(t, repo, "worktree", "add", "-q", "-b", name, wt)
		return addThread(t, s, task, wt), wt
	}
	done := make(chan removalResult, 1)
	s.Threads.Runtime = removalObserver{s.Runtime, done}
	archive := func(t *testing.T, id string, want error) {
		t.Helper()
		if err := s.Threads.Archive(ctx, id, app.ArchiveOptions{}); err != nil {
			t.Fatal(err)
		}
		select {
		case got := <-done:
			if got.id != id || !errors.Is(got.err, want) {
				t.Fatalf("Remove(%s) = %v, want Remove(%s) = %v", got.id, got.err, id, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("timeout waiting for Remove(%s)", id)
		}
		if !archived(t, s, id) {
			t.Fatalf("thread %s was not archived", id)
		}
	}

	t.Run("clean", func(t *testing.T) {
		clean, cleanDir := mk(t, "limpio")
		archive(t, clean.ID, nil)
		if _, err := os.Stat(cleanDir); !os.IsNotExist(err) {
			t.Error("el worktree limpio debía borrarse")
		}
	})
	t.Run("dirty", func(t *testing.T) {
		dirty, dirtyDir := mk(t, "sucio")
		if err := os.WriteFile(filepath.Join(dirtyDir, "x.txt"), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		archive(t, dirty.ID, runtime.ErrDirtyWorktree)
		if _, err := os.Stat(dirtyDir); err != nil {
			t.Error("el worktree con cambios debía conservarse")
		}
		if exists, isDirty, _, err := s.Runtime.WorktreeState(ctx, dirty.ID); err != nil || !exists || !isDirty {
			t.Errorf("estado: %v %v %v", exists, isDirty, err)
		}
		if err := s.Runtime.Remove(ctx, dirty.ID, true); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(dirtyDir); !os.IsNotExist(err) {
			t.Error("la eliminación explícita debía borrar el worktree con cambios")
		}
	})
	t.Run("shared", func(t *testing.T) {
		sharedA, sharedDir := mk(t, "compartido")
		sharedB := addThread(t, s, task, sharedDir)
		archive(t, sharedA.ID, nil)
		if _, err := os.Stat(sharedDir); err != nil {
			t.Error("el worktree compartido debía conservarse")
		}
		if archived(t, s, sharedB.ID) {
			t.Fatal("el segundo hilo debe seguir activo")
		}
		archive(t, sharedB.ID, nil)
		if _, err := os.Stat(sharedDir); !os.IsNotExist(err) {
			t.Error("el último hilo archivado debía liberar el worktree")
		}
	})
}

func TestCardsUseThreadState(t *testing.T) {
	ctx := context.Background()
	s, _ := newFinishServer(t, Settings{})
	task, err := s.Store.Tasks().Create(ctx, data.Task{Title: "Estado del hilo"})
	if err != nil {
		t.Fatal(err)
	}
	thread := addThread(t, s, task, "")
	for status, want := range map[string]string{"working": "working", "waiting": "needs_you", "error": "needs_you"} {
		if err := s.Store.SetThreadState(ctx, thread.ID, status, ""); err != nil {
			t.Fatal(err)
		}
		cards, err := s.Cards(ctx, []data.Task{task})
		if err != nil || len(cards) != 1 || cards[0].Column != want || len(cards[0].Threads) != 1 || cards[0].Threads[0].Status != status {
			t.Fatalf("%s: cards = %+v: %v", status, cards, err)
		}
	}
}

func TestArchiveOnlyAfterFinalPullAndResetOnRestore(t *testing.T) {
	ctx := t.Context()
	s, _ := newFinishServer(t, Settings{ArchiveThreadsOnFinish: true})
	project, err := s.Store.Projects().Create(ctx, data.Project{Name: "Cycles"})
	if err != nil {
		t.Fatal(err)
	}
	repo, err := s.Store.Repositories().Create(ctx, data.Repository{ProjectID: project.ID, RemoteURL: "https://github.com/o/r.git"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.Store.Tasks().Create(ctx, data.Task{Title: "Multi", RepositoryID: &repo.ID})
	if err != nil {
		t.Fatal(err)
	}
	th := addThread(t, s, task, "")
	other := addThread(t, s, task, "")
	link := func(id string, number int64) {
		t.Helper()
		if _, err := s.Store.ThreadPulls().Link(ctx, id, repo.ID, number, "", "manual"); err != nil {
			t.Fatal(err)
		}
	}
	record := func(n int, state string) {
		t.Helper()
		if err := s.Tasks.RecordPullState(ctx, "o/r", n, state); err != nil {
			t.Fatal(err)
		}
		s.Tasks.Finish(ctx)
	}
	link(th.ID, 1)
	link(th.ID, 2)
	link(other.ID, 2)
	record(1, "merged")
	if archived(t, s, th.ID) {
		t.Fatal("missing state must block archival")
	}
	record(2, "draft")
	if archived(t, s, th.ID) {
		t.Fatal("draft must block archival")
	}
	record(2, "closed")
	if !archived(t, s, th.ID) || archived(t, s, other.ID) {
		t.Fatal("each thread needs its own merge")
	}
	c, err := s.Tasks.Card(ctx, task.ID)
	if err != nil || len(c.Pulls) != 2 || len(c.ArchivedThreads) != 1 {
		t.Fatalf("shared pull or delivery lost: %+v %v", c, err)
	}
	if _, err := s.ThreadAction(ctx, th.ID, "unarchive", "", "", "", app.ArchiveOptions{}); err != nil {
		t.Fatal(err)
	}
	s.Tasks.Finish(ctx)
	if archived(t, s, th.ID) {
		t.Fatal("previous cycle archived restored thread")
	}
	link(th.ID, 3)
	record(3, "merged")
	if !archived(t, s, th.ID) {
		t.Fatal("new cycle must finish independently")
	}
}
