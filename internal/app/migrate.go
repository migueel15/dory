package app

import (
	"context"
	"net/http"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

// MigratePeerClient is the subset of the mesh client needed to migrate threads.
type MigratePeerClient interface {
	Sync(ctx context.Context, nodeID string) error
	Call(ctx context.Context, nodeID, method, path string, body, out any) error
}

// MigrateDeps holds the dependencies needed to migrate a thread between nodes.
type MigrateDeps struct {
	Store   *data.Store
	Runtime *runtime.Manager
	Peers   MigratePeerClient
	NodeID  string
}

// MigrateThreadRequest describes a thread migration to another node.
type MigrateThreadRequest struct {
	ThreadID       string
	TargetNodeID   string
	CloneIfMissing bool
	BranchConflict string
}

// MigrateThreadResult reports the outcome of migrating a thread.
type MigrateThreadResult struct {
	Thread             data.Thread `json:"thread"`
	WorktreePath       string      `json:"worktree_path,omitempty"`
	IsolatedDueToDirty bool        `json:"isolated_due_to_dirty"`
	DerivedBranch      bool        `json:"derived_branch"`
	NativeSession      bool        `json:"native_session"`
	ClonedRepo         bool        `json:"cloned_repo"`
}

// ValidateMigrateThread checks the preconditions that do not require the thread
// to be idle yet.
func ValidateMigrateThread(ctx context.Context, deps MigrateDeps, t data.Thread, targetNodeID string) error {
	if targetNodeID == "" {
		return apperr.New(apperr.Invalid, "target_node_id is required")
	}
	if targetNodeID == t.NodeID {
		return apperr.New(apperr.Invalid, "el hilo ya está en ese entorno")
	}
	sides, err := deps.Store.SideThreads(ctx, t.ID, false)
	if err != nil {
		return err
	}
	if t.SideOf != nil || len(sides) > 0 {
		return apperr.New(apperr.Invalid, "un chat lateral comparte la carpeta de su hilo principal: elimina o archiva los chats laterales antes de mover el hilo")
	}
	if deps.Peers == nil {
		return apperr.New(apperr.Unreachable, "mesh no disponible")
	}
	return nil
}

// MigrateThread moves a thread to another node, preserving its history, native
// session and git state. If the thread is owned by a remote node, the request
// is forwarded to that node.
func MigrateThread(ctx context.Context, deps MigrateDeps, req MigrateThreadRequest) (*MigrateThreadResult, error) {
	t, err := deps.Store.Threads().Get(ctx, req.ThreadID)
	if err != nil {
		return nil, err
	}
	if err := ValidateMigrateThread(ctx, deps, t, req.TargetNodeID); err != nil {
		return nil, err
	}

	if t.NodeID != deps.NodeID {
		callCtx, cancel := context.WithTimeout(ctx, workspace.CloneTimeout+2*time.Minute)
		defer cancel()
		var res MigrateThreadResult
		payload := map[string]any{
			"target_node_id":   req.TargetNodeID,
			"clone_if_missing": req.CloneIfMissing,
			"branch_conflict":  req.BranchConflict,
		}
		if err := deps.Peers.Call(callCtx, t.NodeID, http.MethodPost, "/api/threads/"+t.ID+"/migrate", payload, &res); err != nil {
			return nil, err
		}
		return &res, nil
	}

	// The destination needs the replicated thread before inserting runtime rows.
	if err := deps.Peers.Sync(ctx, req.TargetNodeID); err != nil {
		return nil, apperr.Wrap(apperr.Unavailable, err, "no se pudo sincronizar el destino. El hilo sigue en el origen")
	}
	pkg, err := deps.Runtime.ExportThread(ctx, t.ID)
	if err != nil {
		return nil, err
	}
	t = pkg.Thread
	pkg.CloneIfMissing = req.CloneIfMissing
	pkg.BranchConflict = req.BranchConflict

	if t.ProjectID != nil && *t.ProjectID != "" {
		repos, err := deps.Store.Repositories().List(ctx, data.Filter{
			Fields: map[string]any{"project_id": *t.ProjectID},
			Limit:  1,
		})
		if err == nil && len(repos) > 0 {
			pkg.RepositoryID = repos[0].ID
			pkg.RemoteURL = repos[0].RemoteURL
		}
	}

	callCtx, cancel := context.WithTimeout(ctx, workspace.CloneTimeout+2*time.Minute)
	defer cancel()

	var res runtime.ImportThreadResult
	if err := deps.Peers.Call(callCtx, req.TargetNodeID, http.MethodPost, "/api/threads/"+t.ID+"/import", pkg, &res); err != nil {
		return nil, err
	}

	patch := map[string]any{"node_id": req.TargetNodeID}
	if res.Branch != "" {
		patch["branch"] = res.Branch
	}
	if _, err = deps.Store.Threads().Patch(ctx, t.ID, patch); err != nil {
		return nil, err
	}

	// Once ownership is published, a disconnected caller must not interrupt
	// replication. Keep the source copy if the peer cannot acknowledge it.
	commitCtx, stop := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
	defer stop()
	if err := deps.Peers.Sync(commitCtx, req.TargetNodeID); err != nil {
		return nil, apperr.Wrap(apperr.Unavailable, err, "hilo importado, pendiente de sincronizar su ubicación. Se conserva la copia de origen")
	}
	updated, err := deps.Store.Threads().Get(commitCtx, t.ID)
	if err != nil {
		return nil, err
	}
	if updated.NodeID != req.TargetNodeID {
		return nil, apperr.New(apperr.Conflict, "la ubicación del hilo cambió durante la migración")
	}
	deps.Runtime.CleanupMigratedSource(commitCtx, t.ID, pkg.SourceWorktree, pkg.Git != nil && pkg.Git.IsWorktree)

	return &MigrateThreadResult{
		Thread:             updated,
		WorktreePath:       res.WorktreePath,
		IsolatedDueToDirty: res.IsolatedDueToDirty,
		DerivedBranch:      res.DerivedBranch,
		NativeSession:      res.NativeSession,
		ClonedRepo:         res.ClonedRepo,
	}, nil
}
