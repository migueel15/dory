package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

const maxMigrateBody = 64 << 20 // 64 MiB

type migrateThreadRequest struct {
	TargetNodeID   string `json:"target_node_id"`
	CloneIfMissing bool   `json:"clone_if_missing"`
	BranchConflict string `json:"branch_conflict"`
}

type migrateThreadResponse struct {
	Thread             data.Thread `json:"thread"`
	WorktreePath       string      `json:"worktree_path,omitempty"`
	IsolatedDueToDirty bool        `json:"isolated_due_to_dirty"`
	DerivedBranch      bool        `json:"derived_branch"`
	NativeSession      bool        `json:"native_session"`
	ClonedRepo         bool        `json:"cloned_repo"`
}

func (s *Server) postMigrateThread(w http.ResponseWriter, r *http.Request, t data.Thread) {
	var body migrateThreadRequest
	if !decode(w, r, &body) {
		return
	}
	if body.TargetNodeID == "" {
		writeErr(w, r, apperr.New(apperr.Invalid, "target_node_id is required"))
		return
	}
	if body.TargetNodeID == s.Node.ID {
		writeErr(w, r, apperr.New(apperr.Invalid, "el hilo ya está en ese entorno"))
		return
	}
	sides, err := s.Store.SideThreads(r.Context(), t.ID, false)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if t.SideOf != nil || len(sides) > 0 {
		writeErr(w, r, apperr.New(apperr.Invalid, "un chat lateral comparte la carpeta de su hilo principal: elimina o archiva los chats laterales antes de mover el hilo"))
		return
	}
	if s.PeerClient == nil {
		writeErr(w, r, apperr.New(apperr.Unreachable, "mesh no disponible"))
		return
	}

	// The destination needs the replicated thread before inserting runtime rows.
	if err := s.PeerClient.Sync(r.Context(), body.TargetNodeID); err != nil {
		writeErr(w, r, apperr.Wrap(apperr.Unavailable, err, "no se pudo sincronizar el destino. El hilo sigue en el origen"))
		return
	}
	pkg, err := s.Runtime.ExportThread(r.Context(), t.ID)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	t = pkg.Thread
	pkg.CloneIfMissing = body.CloneIfMissing
	pkg.BranchConflict = body.BranchConflict

	if t.ProjectID != nil && *t.ProjectID != "" {
		repos, err := s.Store.Repositories().List(r.Context(), data.Filter{
			Fields: map[string]any{"project_id": *t.ProjectID},
			Limit:  1,
		})
		if err == nil && len(repos) > 0 {
			pkg.RepositoryID = repos[0].ID
			pkg.RemoteURL = repos[0].RemoteURL
		}
	}

	callCtx, cancel := context.WithTimeout(r.Context(), workspace.CloneTimeout+2*time.Minute)
	defer cancel()

	var res runtime.ImportThreadResult
	if err := s.PeerClient.Call(callCtx, body.TargetNodeID, http.MethodPost, "/api/threads/"+t.ID+"/import", pkg, &res); err != nil {
		writeErr(w, r, err)
		return
	}

	patch := map[string]any{"node_id": body.TargetNodeID}
	if res.Branch != "" {
		patch["branch"] = res.Branch
	}
	_, err = s.Store.Threads().Patch(r.Context(), t.ID, patch)
	if err != nil {
		writeErr(w, r, err)
		return
	}

	// Once ownership is published, a disconnected caller must not interrupt
	// replication. Keep the source copy if the peer cannot acknowledge it.
	commitCtx, stop := context.WithTimeout(context.WithoutCancel(r.Context()), time.Minute)
	defer stop()
	if err := s.PeerClient.Sync(commitCtx, body.TargetNodeID); err != nil {
		writeErr(w, r, apperr.Wrap(apperr.Unavailable, err, "hilo importado, pendiente de sincronizar su ubicación. Se conserva la copia de origen"))
		return
	}
	updated, err := s.Store.Threads().Get(commitCtx, t.ID)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	if updated.NodeID != body.TargetNodeID {
		writeErr(w, r, apperr.New(apperr.Conflict, "la ubicación del hilo cambió durante la migración"))
		return
	}
	s.Runtime.CleanupMigratedSource(commitCtx, t.ID, pkg.SourceWorktree, pkg.Git != nil && pkg.Git.IsWorktree)

	writeJSON(w, http.StatusOK, migrateThreadResponse{
		Thread:             updated,
		WorktreePath:       res.WorktreePath,
		IsolatedDueToDirty: res.IsolatedDueToDirty,
		DerivedBranch:      res.DerivedBranch,
		NativeSession:      res.NativeSession,
		ClonedRepo:         res.ClonedRepo,
	})
}

func (s *Server) postImportThread(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxMigrateBody)
	var pkg runtime.ThreadMigrationPackage
	if err := json.NewDecoder(r.Body).Decode(&pkg); err != nil {
		writeErr(w, r, apperr.Wrap(apperr.Invalid, err, "invalid migration payload"))
		return
	}
	if pkg.Thread.ID == "" {
		pkg.Thread.ID = r.PathValue("id")
	}

	current, err := s.Store.Threads().Get(r.Context(), pkg.Thread.ID)
	if errors.Is(err, data.ErrNotFound) || (err == nil && current.NodeID != pkg.Thread.NodeID) {
		writeErr(w, r, apperr.New(apperr.Conflict, "el hilo aún no está sincronizado con el destino"))
		return
	}
	if err != nil {
		writeErr(w, r, err)
		return
	}

	var repoDir string
	var clonedRepo bool
	if pkg.Git != nil {
		if pkg.Thread.ProjectID == nil || *pkg.Thread.ProjectID == "" {
			writeErr(w, r, apperr.New(apperr.NoRepository, "el hilo no tiene proyecto asociado"))
			return
		}
		_, path, err := s.Projects.Checkout(r.Context(), *pkg.Thread.ProjectID)
		if err != nil {
			if errors.Is(err, app.ErrRepositoryNotCloned) {
				if !pkg.CloneIfMissing {
					writeErr(w, r, app.ErrRepositoryNotCloned)
					return
				}
				if pkg.RemoteURL == "" {
					writeErr(w, r, apperr.New(apperr.NoRepository, "no se conoce la URL remota del repositorio para clonarlo"))
					return
				}
				reg, regErr := s.Projects.Register(r.Context(), app.RegisterInput{
					RemoteURL: pkg.RemoteURL,
				})
				if regErr != nil {
					writeErr(w, r, regErr)
					return
				}
				path = reg.Path
				clonedRepo = reg.Cloned
			} else {
				writeErr(w, r, err)
				return
			}
		}
		repoDir = path
	}

	res, err := s.Runtime.ImportThread(r.Context(), &pkg, repoDir)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	res.ClonedRepo = clonedRepo
	writeJSON(w, http.StatusOK, res)
}
