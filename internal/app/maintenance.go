package app

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/workspace"
)

// Maintenance reports and frees the space Dory takes on this node.
type Maintenance struct {
	groupCleanupQueued atomic.Bool
	purgedMu           sync.Mutex
	purgedThreads      []string
	Store              *data.Store
	Log                *oplog.Log
	Tasks              *Tasks
	Artifacts          *Artifacts
	DataDir            string
	// CleanInstances removes the development instances whose worktree is gone.
	CleanInstances func()
	// TrimArchivedEvents trims thread_events of archived local threads.
	TrimArchivedEvents func(context.Context) error
}

// MaintenanceReport is the state of one node.
type MaintenanceReport struct {
	DatabaseBytes int64        `json:"database_bytes"`
	Log           oplog.Status `json:"log"`
	// AttachmentsBytes includes the ones of archived threads.
	AttachmentsBytes         int64 `json:"attachments_bytes"`
	ArchivedAttachmentsBytes int64 `json:"archived_attachments_bytes"`
	ModelsBytes              int64 `json:"models_bytes"`
	// ArtifactsBytes is the local history, PDF files and board previews.
	ArtifactsBytes int64          `json:"artifacts_bytes"`
	Worktrees      []NodeWorktree `json:"worktrees"`
	DiskFreeBytes  int64          `json:"disk_free_bytes"`
	DiskTotalBytes int64          `json:"disk_total_bytes"`
}

// NodeWorktree is a worktree on this node and whether it can be cleaned.
type NodeWorktree struct {
	Path   string `json:"path"`
	Branch string `json:"branch"`
	Bytes  int64  `json:"bytes"`
	Merged bool   `json:"merged"`
	Closed bool   `json:"closed"`
	Dirty  bool   `json:"dirty"`
	// Removable worktrees are clean, idle, and every active thread using them
	// belongs to a merged or closed task.
	Removable bool `json:"removable"`
}

// Report measures this node.
func (m *Maintenance) Report(ctx context.Context) (MaintenanceReport, error) {
	var out MaintenanceReport
	var err error
	for _, name := range []string{"dory.db", "dory.db-wal", "dory.db-shm"} {
		if info, err := os.Stat(filepath.Join(m.DataDir, name)); err == nil {
			out.DatabaseBytes += info.Size()
		}
	}
	if out.Log, err = m.Log.Status(ctx); err != nil {
		return out, err
	}
	out.AttachmentsBytes = dirSize(filepath.Join(m.DataDir, "attachments"))
	archived, err := m.archivedAttachments(ctx)
	if err != nil {
		return out, err
	}
	for _, dir := range archived {
		out.ArchivedAttachmentsBytes += dirSize(dir)
	}
	out.ModelsBytes = dirSize(filepath.Join(m.DataDir, "dictation-models"))
	if m.Artifacts != nil {
		if out.ArtifactsBytes, err = m.Artifacts.LocalBytes(ctx); err != nil {
			return out, err
		}
	}
	if out.Worktrees, err = m.worktrees(ctx, true); err != nil {
		return out, err
	}
	out.DiskFreeBytes, out.DiskTotalBytes = diskSpace(m.DataDir)
	return out, nil
}

// Compact checkpoints the log, tidies the artifacts and gives the freed pages
// back to the system.
func (m *Maintenance) Compact(ctx context.Context) error {
	if err := m.Log.Compact(ctx); err != nil {
		return err
	}
	if m.Artifacts != nil {
		if err := m.Artifacts.Tidy(ctx); err != nil {
			return err
		}
	}
	return vacuum(ctx, m.Store.LocalDB())
}

func vacuum(ctx context.Context, db *sql.DB) error {
	// VACUUM may renumber the rows the full text indexes point at.
	for _, query := range []string{
		`VACUUM`,
		`INSERT INTO tasks_fts(tasks_fts) VALUES ('rebuild')`,
		`INSERT INTO memories_fts(memories_fts) VALUES ('rebuild')`,
		`PRAGMA wal_checkpoint(TRUNCATE)`,
	} {
		if _, err := db.ExecContext(ctx, query); err != nil {
			return err
		}
	}
	return nil
}

func (m *Maintenance) archivedAttachments(ctx context.Context) ([]string, error) {
	threads, err := m.Store.Threads().ListAll(ctx, data.Filter{IncludeArchived: true})
	if err != nil {
		return nil, err
	}
	var out []string
	for _, t := range threads {
		if t.ArchivedAt == nil || !safeName(t.ID) {
			continue
		}
		dir := filepath.Join(m.DataDir, "attachments", t.ID)
		if _, err := os.Stat(dir); err == nil {
			out = append(out, dir)
		}
	}
	return out, nil
}

// RemoveArchivedAttachments deletes the files of the archived threads.
func (m *Maintenance) RemoveArchivedAttachments(ctx context.Context) error {
	dirs, err := m.archivedAttachments(ctx)
	if err != nil {
		return err
	}
	for _, dir := range dirs {
		if err := os.RemoveAll(dir); err != nil {
			return err
		}
	}
	return nil
}

// Purged cleans up references and local files after a permanent deletion.
func (m *Maintenance) Purged(t oplog.Target) {
	if t.Entity == "thread" && m.Store != nil {
		m.purgedMu.Lock()
		m.purgedThreads = append(m.purgedThreads, t.ID)
		m.purgedMu.Unlock()
		// A bulk delete already holds groupsMu. Queue one scan for the
		// entire batch and let it run after the group edit has finished.
		// The folders of the deleted threads go in the same scan.
		if m.groupCleanupQueued.Swap(true) {
			return
		}
		go func() {
			m.reconcileGroups()
			m.closePurged()
			m.removeOrphans(context.Background())
		}()
		return
	}
	if t.Entity == "artifact" && m.Artifacts != nil {
		m.Artifacts.Purged(context.Background(), t.ID)
		return
	}
	// "tasks" is the folder that holds the attachments of every task.
	if t.Entity != "task" || !safeName(t.ID) {
		return
	}
	if err := os.RemoveAll(filepath.Join(m.DataDir, "attachments", "tasks", t.ID)); err != nil {
		log.Printf("app: remove attachments of purged task %s: %v", t.ID, err)
	}
}

func (m *Maintenance) reconcileGroups() {
	groupsMu.Lock()
	defer groupsMu.Unlock()
	m.groupCleanupQueued.Store(false)
	if _, err := loadThreadGroups(context.Background(), m.Store); err != nil {
		log.Printf("app: reconcile thread groups after purge: %v", err)
	}
}

// closePurged stops what the deleted threads still had running on this node.
func (m *Maintenance) closePurged() {
	m.purgedMu.Lock()
	ids := m.purgedThreads
	m.purgedThreads = nil
	m.purgedMu.Unlock()
	if m.Tasks == nil {
		return
	}
	for _, id := range ids {
		m.Tasks.Threads.Runtime.CloseThread(id)
	}
}

// removeOrphans deletes the local folders that belonged only to a permanently
// deleted thread or task. The worktree of a thread deleted on its own stays: it
// may have been kept on purpose.
func (m *Maintenance) removeOrphans(ctx context.Context) {
	if m.DataDir == "" {
		return
	}
	for _, f := range []struct{ entity, dir string }{
		{"thread", "attachments"},
		{"thread", "scratch"},
		{"thread", "chats"},
		{"task", filepath.Join("attachments", "tasks")},
	} {
		if err := m.removeOrphansIn(ctx, f.entity, filepath.Join(m.DataDir, f.dir)); err != nil && ctx.Err() == nil {
			log.Printf("app: remove leftover folders in %s: %v", f.dir, err)
		}
	}
	if err := m.removeTaskWorktrees(ctx); err != nil && ctx.Err() == nil {
		log.Printf("app: remove worktrees of deleted tasks: %v", err)
	}
	if m.CleanInstances != nil {
		m.CleanInstances()
	}
}

// removeTaskWorktrees removes the worktrees of the threads deleted with their
// task. One with uncommitted changes stays, and the branches always do.
func (m *Maintenance) removeTaskWorktrees(ctx context.Context) error {
	ids, err := m.Store.ThreadsPurgedWithTask(ctx)
	if err != nil || len(ids) == 0 {
		return err
	}
	roots := []string{filepath.Join(m.DataDir, "worktrees")}
	if m.Tasks != nil {
		if custom := strings.TrimSpace(m.Tasks.Threads.Settings.ThreadSettings().WorktreeRoot); custom != "" {
			if custom, err = expandHome(custom); err != nil {
				return err
			}
			roots = append(roots, custom)
		}
	}
	// A worktree is at <root>/<thread> or <root>/<project>/<thread>.
	parents := roots
	for _, root := range roots {
		entries, _ := os.ReadDir(root)
		for _, entry := range entries {
			if entry.IsDir() {
				parents = append(parents, filepath.Join(root, entry.Name()))
			}
		}
	}
	var failed error
	for _, id := range ids {
		if !safeName(id) {
			continue
		}
		for _, parent := range parents {
			dir := filepath.Join(parent, id)
			if !workspace.IsLinkedWorktree(dir, id) {
				continue
			}
			used, err := m.Store.FolderInUse(ctx, dir)
			if err == nil && !used {
				err = workspace.RemoveWorktree(ctx, dir, false)
			}
			if err != nil && !errors.Is(err, workspace.ErrDirtyWorktree) {
				failed = errors.Join(failed, err)
			}
		}
	}
	return failed
}

func (m *Maintenance) removeOrphansIn(ctx context.Context, entity, root string) error {
	entries, err := os.ReadDir(root)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var ids []string
	for _, entry := range entries {
		if entry.IsDir() && safeName(entry.Name()) {
			ids = append(ids, entry.Name())
		}
	}
	purged, err := m.Store.Purged(ctx, entity, ids)
	if err != nil {
		return err
	}
	var failed error
	for _, id := range purged {
		dir := filepath.Join(root, id)
		// Another thread may have been started in this folder.
		used, err := m.Store.FolderInUse(ctx, dir)
		if err == nil && !used {
			err = os.RemoveAll(dir)
		}
		failed = errors.Join(failed, err)
	}
	return failed
}

func safeName(id string) bool { return id != "" && id != "tasks" && !strings.ContainsAny(id, `/\.`) }

func (m *Maintenance) worktrees(ctx context.Context, measure bool) ([]NodeWorktree, error) {
	list, err := m.Tasks.Threads.Runtime.Worktrees(ctx)
	if err != nil {
		return nil, err
	}
	var tasks []data.Task
	seen := map[string]bool{}
	for _, w := range list {
		for _, t := range w.Threads {
			if t.TaskID == nil || seen[*t.TaskID] {
				continue
			}
			seen[*t.TaskID] = true
			if task, err := m.Store.Tasks().Get(ctx, *t.TaskID); err == nil {
				tasks = append(tasks, task)
			}
		}
	}
	cards, err := m.Tasks.Cards(ctx, tasks)
	if err != nil {
		return nil, err
	}
	merged, closed := map[string]bool{}, map[string]bool{}
	for _, c := range cards {
		merged[c.ID] = c.PRState == "merged"
		closed[c.ID] = c.Stage == "done" || c.Stage == "cancelled"
	}
	out := []NodeWorktree{}
	for _, w := range list {
		n := NodeWorktree{Path: w.Path}
		finished, idle := true, true
		for _, t := range w.Threads {
			task := ""
			if t.TaskID != nil {
				task = *t.TaskID
			}
			n.Merged = n.Merged || merged[task]
			n.Closed = n.Closed || closed[task]
			if t.ArchivedAt == nil {
				finished = finished && (merged[task] || closed[task])
				idle = idle && !m.Tasks.Threads.Runtime.Running(t.ID)
			}
		}
		n.Branch, _ = workspace.CurrentBranch(ctx, w.Path)
		dirty, err := workspace.Dirty(ctx, w.Path)
		// A worktree that cannot be read is treated as holding changes.
		n.Dirty = dirty || err != nil
		n.Removable = !n.Dirty && idle && finished && (n.Merged || n.Closed)
		if measure {
			n.Bytes = dirSize(w.Path)
		}
		out = append(out, n)
	}
	return out, nil
}

// CleanWorktrees removes every removable worktree of this node.
func (m *Maintenance) CleanWorktrees(ctx context.Context) error {
	list, err := m.worktrees(ctx, false)
	if err != nil {
		return err
	}
	for _, w := range list {
		if !w.Removable {
			continue
		}
		if err := workspace.RemoveWorktree(ctx, w.Path, false); err != nil {
			return err
		}
	}
	return nil
}

// Start applies the trash retention, compacts, tidies the artifacts and removes
// leftover folders every hour. The folders are also checked at once, because a
// deletion may have been interrupted.
func (m *Maintenance) Start(ctx context.Context) {
	go func() {
		m.removeOrphans(ctx)
		if m.TrimArchivedEvents != nil {
			if err := m.TrimArchivedEvents(ctx); err != nil && ctx.Err() == nil {
				log.Printf("app: trim archived events: %v", err)
			}
		}
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
			if err := m.Store.ApplyRetention(ctx); err != nil && ctx.Err() == nil {
				log.Printf("app: trash retention: %v", err)
			}
			if err := m.Log.Compact(ctx); err != nil && ctx.Err() == nil {
				log.Printf("app: compact: %v", err)
			}
			if m.Artifacts != nil {
				if err := m.Artifacts.Tidy(ctx); err != nil && ctx.Err() == nil {
					log.Printf("app: tidy artifacts: %v", err)
				}
			}
			if m.TrimArchivedEvents != nil {
				if err := m.TrimArchivedEvents(ctx); err != nil && ctx.Err() == nil {
					log.Printf("app: trim archived events: %v", err)
				}
			}
			m.removeOrphans(ctx)
		}
	}()
}

// dirSize adds up the files under dir, without following links.
func dirSize(dir string) int64 {
	var total int64
	filepath.WalkDir(dir, func(_ string, entry fs.DirEntry, err error) error {
		if err == nil && entry.Type().IsRegular() {
			if info, err := entry.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total
}
