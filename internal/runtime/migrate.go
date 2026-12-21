package runtime

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"os"
	"path/filepath"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/workspace"
)

// MigratedMessage is one raw row of thread_messages transferred between nodes.
type MigratedMessage struct {
	ID             string `json:"id"`
	RunID          string `json:"run_id"`
	Role           string `json:"role"`
	Text           string `json:"text"`
	Title          string `json:"title"`
	Detail         string `json:"detail"`
	Status         string `json:"status"`
	Streaming      int    `json:"streaming"`
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
	Tool           string `json:"tool"`
	SenderThreadID string `json:"sender_thread_id"`
	Code           string `json:"code"`
	Params         string `json:"params"`
}

// MigratedEvent is one raw row of thread_events transferred between nodes.
type MigratedEvent struct {
	Seq       int64  `json:"seq"`
	RunID     string `json:"run_id"`
	Type      string `json:"type"`
	ItemID    string `json:"item_id"`
	Payload   string `json:"payload"`
	CreatedAt string `json:"created_at"`
}

// MigratedQueueItem is one raw row of thread_queue transferred between nodes.
type MigratedQueueItem struct {
	RunID          string `json:"run_id"`
	Position       int    `json:"position"`
	Text           string `json:"text"`
	Files          string `json:"files"`
	SenderThreadID string `json:"sender_thread_id"`
	CreatedAt      string `json:"created_at"`
	Question       string `json:"question_id,omitempty"`
}

// ThreadMigrationPackage carries everything needed to resume a thread on
// another node with identical conversation, agent session and git state.
type ThreadMigrationPackage struct {
	Thread         data.Thread             `json:"thread"`
	SourceNodeID   string                  `json:"source_node_id"`
	SourceWorktree string                  `json:"source_worktree"`
	BaseBranch     string                  `json:"base_branch"`
	RepositoryID   string                  `json:"repository_id,omitempty"`
	RemoteURL      string                  `json:"remote_url,omitempty"`
	CloneIfMissing bool                    `json:"clone_if_missing,omitempty"`
	BranchConflict string                  `json:"branch_conflict,omitempty"`
	Messages       []MigratedMessage       `json:"messages"`
	Events         []MigratedEvent         `json:"events"`
	Queue          []MigratedQueueItem     `json:"queue"`
	Questions      []map[string]any        `json:"questions,omitempty"`
	Git            *workspace.GitTransfer  `json:"git,omitempty"`
	Session        *harness.SessionPackage `json:"session,omitempty"`
}

// ImportThreadResult reports the outcome of importing a thread on the target node.
type ImportThreadResult struct {
	WorktreePath       string `json:"worktree_path"`
	Branch             string `json:"branch"`
	IsolatedDueToDirty bool   `json:"isolated_due_to_dirty"`
	DerivedBranch      bool   `json:"derived_branch"`
	NativeSession      bool   `json:"native_session"`
	ClonedRepo         bool   `json:"cloned_repo"`
}

// ExportThread snapshots a local idle thread for migration to another node.
func (m *Manager) ExportThread(ctx context.Context, id string) (*ThreadMigrationPackage, error) {
	t, err := m.local(ctx, id)
	if err != nil {
		return nil, err
	}
	if m.Running(id) {
		return nil, apperr.New(apperr.Busy, "espera a que termine el turno actual antes de migrar el hilo")
	}

	var sessionID, worktreePath, baseBranch string
	err = m.db.QueryRowContext(ctx,
		`SELECT session_id, worktree_path, base_branch FROM thread_runtime WHERE thread_id = ?`, id,
	).Scan(&sessionID, &worktreePath, &baseBranch)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}

	pkg := &ThreadMigrationPackage{
		Thread:         t,
		SourceNodeID:   m.node,
		SourceWorktree: worktreePath,
		BaseBranch:     baseBranch,
	}

	// Messages
	rows, err := m.db.QueryContext(ctx, `
		SELECT id, run_id, role, text, title, detail, status, streaming,
		       created_at, updated_at, tool, sender_thread_id, code, params
		FROM thread_messages WHERE thread_id = ? ORDER BY seq ASC`, id)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var msg MigratedMessage
		if err := rows.Scan(
			&msg.ID, &msg.RunID, &msg.Role, &msg.Text, &msg.Title, &msg.Detail,
			&msg.Status, &msg.Streaming, &msg.CreatedAt, &msg.UpdatedAt,
			&msg.Tool, &msg.SenderThreadID, &msg.Code, &msg.Params,
		); err != nil {
			rows.Close()
			return nil, err
		}
		pkg.Messages = append(pkg.Messages, msg)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Events
	evRows, err := m.db.QueryContext(ctx, `
		SELECT seq, run_id, type, item_id, payload, created_at
		FROM thread_events WHERE thread_id = ? ORDER BY seq ASC`, id)
	if err != nil {
		return nil, err
	}
	for evRows.Next() {
		var ev MigratedEvent
		if err := evRows.Scan(&ev.Seq, &ev.RunID, &ev.Type, &ev.ItemID, &ev.Payload, &ev.CreatedAt); err != nil {
			evRows.Close()
			return nil, err
		}
		pkg.Events = append(pkg.Events, ev)
	}
	evRows.Close()
	if err := evRows.Err(); err != nil {
		return nil, err
	}

	// Queue
	qRows, err := m.db.QueryContext(ctx, `
		SELECT run_id, position, text, files, sender_thread_id, created_at, question_id
		FROM thread_queue WHERE thread_id = ? ORDER BY position ASC`, id)
	if err != nil {
		return nil, err
	}
	for qRows.Next() {
		var q MigratedQueueItem
		if err := qRows.Scan(&q.RunID, &q.Position, &q.Text, &q.Files, &q.SenderThreadID, &q.CreatedAt, &q.Question); err != nil {
			qRows.Close()
			return nil, err
		}
		pkg.Queue = append(pkg.Queue, q)
	}
	qRows.Close()
	if err := qRows.Err(); err != nil {
		return nil, err
	}

	if pkg.Questions, err = m.exportQuestions(ctx, id); err != nil {
		return nil, err
	}

	// Git state (for code threads belonging to a project with a git workspace)
	if t.Mode != "chat" && t.ProjectID != nil && *t.ProjectID != "" && worktreePath != "" {
		if repoRoot := workspace.RepoRoot(ctx, worktreePath); repoRoot != "" {
			gitState, err := workspace.ExportGitState(ctx, repoRoot, baseBranch)
			if err != nil {
				return nil, err
			}
			pkg.Git = gitState
		}
	}

	// Native agent session (optional; falls back to portable history if unsupported)
	if sessionID != "" {
		if drv, ok := m.provider(t.Provider); ok {
			if st, ok := drv.(harness.SessionTransfer); ok {
				home, _ := os.UserHomeDir()
				if sp, err := st.ExportSession(m.Paths(home), sessionID); err == nil && sp != nil {
					pkg.Session = sp
				} else if err != nil {
					log.Printf("migrate: export native session %s (%s): %v (will use portable fallback)", id, t.Provider, err)
				}
			}
		}
	}

	return pkg, nil
}

// ImportThread restores a migrated thread's git state, native session and local
// database tables on this node.
func (m *Manager) ImportThread(ctx context.Context, pkg *ThreadMigrationPackage, repoDir string) (*ImportThreadResult, error) {
	if pkg == nil || pkg.Thread.ID == "" {
		return nil, apperr.New(apperr.Invalid, "invalid migration package")
	}

	res := &ImportThreadResult{
		Branch: pkg.Thread.Branch,
	}

	var dstWorktree, workspaceRoot string
	var createdWT bool
	if pkg.Git != nil {
		if repoDir == "" {
			return nil, apperr.New(apperr.RepositoryNotClone, "el repositorio no está clonado en el nodo destino")
		}
		wtDir := filepath.Join(m.dataDir, "worktrees", pkg.Thread.ID)
		root := workspace.RepoRoot(ctx, repoDir)
		if root == "" {
			return nil, apperr.New(apperr.NoRepository, "destination folder has no Git repository")
		}
		gitRes, err := workspace.ImportGitState(ctx, root, wtDir, pkg.Git, workspace.ImportGitOptions{
			BranchConflict: pkg.BranchConflict,
		})
		if err != nil {
			return nil, err
		}
		workspaceRoot = gitRes.WorktreePath
		dstWorktree, err = workspace.ProjectDirectory(root, repoDir, workspaceRoot)
		if err != nil {
			if gitRes.CreatedWorktree {
				_ = workspace.RemoveWorktree(ctx, workspaceRoot, true)
			}
			return nil, err
		}
		createdWT = gitRes.CreatedWorktree
		res.WorktreePath = dstWorktree
		res.Branch = gitRes.Branch
		res.IsolatedDueToDirty = gitRes.IsolatedDueToDirty
		res.DerivedBranch = gitRes.DerivedBranch
	} else if repoDir != "" {
		dstWorktree = repoDir
		workspaceRoot = workspace.RepoRoot(ctx, repoDir)
		res.WorktreePath = dstWorktree
	} else {
		dstWorktree = filepath.Join(m.dataDir, "scratch", pkg.Thread.ID)
		if err := os.MkdirAll(dstWorktree, 0o755); err != nil {
			return nil, err
		}
		res.WorktreePath = dstWorktree
	}

	rollbackGit := func() {
		if createdWT && dstWorktree != "" {
			_ = workspace.RemoveWorktree(ctx, workspaceRoot, true)
		}
	}

	// Import native session if available; fall back to empty session_id (portable history).
	var newSessionID string
	if pkg.Session != nil {
		if drv, ok := m.provider(pkg.Thread.Provider); ok {
			if st, ok := drv.(harness.SessionTransfer); ok {
				home, _ := os.UserHomeDir()
				sid, err := st.ImportSession(m.Paths(home), pkg.Session, pkg.SourceWorktree, dstWorktree)
				if err == nil && sid != "" {
					newSessionID = sid
					res.NativeSession = true
				} else if err != nil {
					log.Printf("migrate: import native session %s (%s): %v (falling back to portable history)", pkg.Thread.ID, pkg.Thread.Provider, err)
				}
			}
		}
	}

	// Write localdb state atomically.
	tx, err := m.db.BeginTx(ctx, nil)
	if err != nil {
		rollbackGit()
		return nil, err
	}
	defer tx.Rollback()

	id := pkg.Thread.ID
	for _, stmt := range []string{
		`DELETE FROM thread_messages WHERE thread_id = ?`,
		`DELETE FROM thread_events WHERE thread_id = ?`,
		`DELETE FROM thread_queue WHERE thread_id = ?`,
		`DELETE FROM thread_questions WHERE thread_id = ?`,
	} {
		if _, err := tx.ExecContext(ctx, stmt, id); err != nil {
			rollbackGit()
			return nil, err
		}
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO thread_runtime (thread_id, session_id, worktree_path, base_branch, workspace_root)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(thread_id) DO UPDATE SET
			session_id = excluded.session_id,
			worktree_path = excluded.worktree_path,
			workspace_root = excluded.workspace_root,
			base_branch = excluded.base_branch`,
		id, newSessionID, dstWorktree, pkg.BaseBranch, workspaceRoot,
	); err != nil {
		rollbackGit()
		return nil, err
	}

	for _, msg := range pkg.Messages {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO thread_messages (
				id, thread_id, run_id, role, text, title, detail, status, streaming,
				created_at, updated_at, tool, sender_thread_id, code, params
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			msg.ID, id, msg.RunID, msg.Role, msg.Text, msg.Title, msg.Detail,
			msg.Status, msg.Streaming, msg.CreatedAt, msg.UpdatedAt,
			msg.Tool, msg.SenderThreadID, msg.Code, msg.Params,
		); err != nil {
			rollbackGit()
			return nil, err
		}
	}

	for _, ev := range pkg.Events {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO thread_events (thread_id, seq, run_id, type, item_id, payload, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			id, ev.Seq, ev.RunID, ev.Type, ev.ItemID, ev.Payload, ev.CreatedAt,
		); err != nil {
			rollbackGit()
			return nil, err
		}
	}

	for _, q := range pkg.Queue {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO thread_queue (thread_id, run_id, position, text, files, sender_thread_id, created_at, question_id)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			id, q.RunID, q.Position, q.Text, q.Files, q.SenderThreadID, q.CreatedAt, q.Question,
		); err != nil {
			rollbackGit()
			return nil, err
		}
	}

	if err := importQuestions(ctx, tx, id, pkg.Questions); err != nil {
		rollbackGit()
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		rollbackGit()
		return nil, err
	}

	return res, nil
}

// CleanupMigratedSource removes local runtime state (and the linked worktree,
// if the thread owned one) on the source node after ownership has transferred.
func (m *Manager) CleanupMigratedSource(ctx context.Context, id, srcWorktree string, removeWorktree bool) {
	tx, err := m.db.BeginTx(ctx, nil)
	if err == nil {
		_, _ = tx.ExecContext(ctx, `DELETE FROM thread_queue WHERE thread_id = ?`, id)
		_, _ = tx.ExecContext(ctx, `DELETE FROM thread_questions WHERE thread_id = ?`, id)
		_, _ = tx.ExecContext(ctx, `DELETE FROM thread_events WHERE thread_id = ?`, id)
		_, _ = tx.ExecContext(ctx, `DELETE FROM thread_messages WHERE thread_id = ?`, id)
		_, _ = tx.ExecContext(ctx, `DELETE FROM thread_runtime WHERE thread_id = ?`, id)
		_ = tx.Commit()
	}
	if removeWorktree && srcWorktree != "" {
		root := workspace.RepoRoot(ctx, srcWorktree)
		if root == "" {
			return
		}
		if use, err := m.WorktreeUse(ctx, root, id); err != nil || use.Threads > 0 {
			return
		}
		if err := workspace.RemoveWorktree(ctx, root, true); err != nil {
			log.Printf("migrate: cleanup source worktree %s: %v", srcWorktree, err)
		}
	}
}
