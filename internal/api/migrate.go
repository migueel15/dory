package api

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/runtime"
)

const maxMigrateBody = 64 << 20 // 64 MiB

type migrateThreadRequest struct {
	TargetNodeID   string `json:"target_node_id"`
	CloneIfMissing bool   `json:"clone_if_missing"`
	BranchConflict string `json:"branch_conflict"`
}

func (s *Server) postMigrateThread(w http.ResponseWriter, r *http.Request, t data.Thread) {
	var body migrateThreadRequest
	if !decode(w, r, &body) {
		return
	}
	var peers app.MigratePeerClient
	if s.PeerClient != nil {
		peers = s.PeerClient
	}
	res, err := app.MigrateThread(r.Context(), app.MigrateDeps{
		Store:   s.Store,
		Runtime: s.Runtime,
		Peers:   peers,
		NodeID:  s.Node.ID,
	}, app.MigrateThreadRequest{
		ThreadID:       t.ID,
		TargetNodeID:   body.TargetNodeID,
		CloneIfMissing: body.CloneIfMissing,
		BranchConflict: body.BranchConflict,
	})
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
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
