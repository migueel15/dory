package api

import (
	"context"
	"net/http"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/oplog"
)

// Trash is the archived content of the mesh and how long it lives.
type Trash struct {
	Items         []data.TrashItem `json:"items"`
	RetentionDays int              `json:"retention_days"`
}

// TrashPurge names the items to delete for good; All empties the trash.
type TrashPurge struct {
	Items []oplog.Target `json:"items"`
	All   bool           `json:"all"`
}

func (s *Server) mountMaintenance(mux *http.ServeMux) {
	if s.Maintenance == nil {
		return
	}
	mux.HandleFunc("GET /api/trash", s.writeTrash)
	mux.HandleFunc("PUT /api/trash/retention", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Days int `json:"days"`
		}
		if !decode(w, r, &body) {
			return
		}
		if err := s.Store.SetRetentionDays(r.Context(), body.Days); err != nil {
			writeErr(w, r, err)
			return
		}
		s.writeTrash(w, r)
	})
	mux.HandleFunc("POST /api/trash/restore", func(w http.ResponseWriter, r *http.Request) {
		var item oplog.Target
		if !decode(w, r, &item) {
			return
		}
		if err := s.Store.Restore(r.Context(), item.Entity, item.ID); err != nil {
			writeErr(w, r, err)
			return
		}
		s.writeTrash(w, r)
	})
	mux.HandleFunc("POST /api/trash/purge", func(w http.ResponseWriter, r *http.Request) {
		var body TrashPurge
		if !decode(w, r, &body) {
			return
		}
		if body.All {
			items, err := s.Store.Trash(r.Context())
			if err != nil {
				writeErr(w, r, err)
				return
			}
			body.Items = nil
			for _, i := range items {
				body.Items = append(body.Items, oplog.Target{Entity: i.Entity, ID: i.ID})
			}
		}
		if _, err := s.Store.Purge(r.Context(), oplog.PurgeManual, body.Items); err != nil {
			writeErr(w, r, err)
			return
		}
		s.writeTrash(w, r)
	})
	mux.HandleFunc("GET /api/nodes/{node}/maintenance", s.onNode(s.writeMaintenance))
	actions := map[string]func(context.Context) error{
		"compact":     s.Maintenance.Compact,
		"attachments": s.Maintenance.RemoveArchivedAttachments,
		"worktrees":   s.Maintenance.CleanWorktrees,
	}
	mux.HandleFunc("POST /api/nodes/{node}/maintenance/{action}", s.onNode(func(w http.ResponseWriter, r *http.Request) {
		run, ok := actions[r.PathValue("action")]
		if !ok {
			writeErr(w, r, data.ErrNotFound)
			return
		}
		if err := run(r.Context()); err != nil {
			writeErr(w, r, err)
			return
		}
		s.writeMaintenance(w, r)
	}))
}

func (s *Server) writeTrash(w http.ResponseWriter, r *http.Request) {
	items, err := s.Store.Trash(r.Context())
	if err != nil {
		writeErr(w, r, err)
		return
	}
	days, err := s.Store.RetentionDays(r.Context())
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, Trash{items, days})
}

func (s *Server) writeMaintenance(w http.ResponseWriter, r *http.Request) {
	report, err := s.Maintenance.Report(r.Context())
	if err != nil {
		writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, report)
}
