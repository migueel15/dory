package data

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/oplog"
)

// DefaultRetentionDays is how long an archived item stays in the trash.
const DefaultRetentionDays = 30

const retentionSetting = "trash_retention_days"

// TrashItem is an archived row that can be restored or deleted for good.
type TrashItem struct {
	Entity     string `json:"entity"`
	ID         string `json:"id"`
	Title      string `json:"title"`
	ArchivedAt string `json:"archived_at"`
	Bytes      int64  `json:"bytes"`
}

// trashKinds are the entities whose archived rows are in the trash. Threads are
// kept until they or their task are deleted, and system skills are managed by the catalog.
var trashKinds = []struct{ entity, table, title, content, where string }{
	{"project", "projects", "name", "name || description || icon", ""},
	{"task", "tasks", "title", "title || description", ""},
	{"plan", "plans", "COALESCE((SELECT title FROM tasks WHERE tasks.id = x.task_id), '')", "sections || open_questions || body_md", ""},
	{"memory", "memories", "title", "title || content", ""},
	{"skill", "skills", "name", "description || body_md || files", " AND source <> 'system'"},
	{"notice", "notices", "title", "title || body", ""},
	{"artifact", "artifacts", "title", "title || body || metadata", ""},
}

func trashQuery() string {
	parts := make([]string, len(trashKinds))
	for i, k := range trashKinds {
		e := "'" + k.entity + "'"
		parts[i] = "SELECT " + e + " AS entity, x.id, " + k.title + " AS title, x.archived_at, length(CAST(" + k.content + " AS blob))" +
			" + COALESCE((SELECT SUM(length(CAST(fields AS blob))) FROM ops WHERE entity = " + e + " AND entity_id = x.id), 0)" +
			" + COALESCE((SELECT length(CAST(columns AS blob)) FROM row_snapshots WHERE entity = " + e + " AND entity_id = x.id), 0)" +
			" + COALESCE((SELECT SUM(length(CAST(text AS blob))) FROM row_snapshot_versions WHERE entity = " + e + " AND entity_id = x.id), 0)" +
			" FROM " + k.table + " AS x WHERE x.archived_at IS NOT NULL" + k.where
	}
	return strings.Join(parts, " UNION ALL ") + " ORDER BY 4 DESC, 2"
}

// Trash lists what is archived, the latest first.
func (s *Store) Trash(ctx context.Context) ([]TrashItem, error) {
	rows, err := s.db.QueryContext(ctx, trashQuery())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TrashItem{}
	for rows.Next() {
		var i TrashItem
		if err := rows.Scan(&i.Entity, &i.ID, &i.Title, &i.ArchivedAt, &i.Bytes); err != nil {
			return nil, err
		}
		out = append(out, i)
	}
	return out, rows.Err()
}

// Restore takes an item out of the trash.
func (s *Store) Restore(ctx context.Context, entity, id string) error {
	for _, k := range trashKinds {
		if k.entity != entity {
			continue
		}
		_, err := Resource[map[string]any]{s, entity}.Patch(ctx, id, Fields{"archived_at": nil})
		return err
	}
	return ErrInvalid.Msgf("%s cannot be restored", entity)
}

// dependents are the rows that cannot outlive an item, found by queries that
// take its id. Repositories bring their own.
var dependents = map[string][]struct{ entity, query string }{
	"task": {
		{"plan", `SELECT id FROM plans WHERE task_id = ?1`},
		{"task_dependency", `SELECT task_id || '/' || depends_on_id FROM task_dependencies WHERE task_id = ?1 OR depends_on_id = ?1`},
	},
	"project": {{"project_location", `SELECT project_id || '/' || node_id FROM project_locations WHERE project_id = ?1`}, {"repository", `SELECT id FROM repositories WHERE project_id = ?1`}},
	"repository": {
		{"repository_location", `SELECT repository_id || '/' || node_id FROM repository_locations WHERE repository_id = ?1`},
		{"thread_pull", `SELECT thread_id || '/' || repository_id || '/' || number FROM thread_pulls WHERE repository_id = ?1`},
	},
	"skill": {{"skill_state", `SELECT skill_id || '/' || node_id FROM skill_states WHERE skill_id = ?1`}},
	"artifact": {
		{"artifact_link", `SELECT artifact_id || '/' || thread_id FROM artifact_links WHERE artifact_id = ?1`},
		{"artifact_data", `SELECT artifact_id || '/' || key FROM artifact_data WHERE artifact_id = ?1`},
	},
}

// Purge deletes trashed items for good on every node, with what depends on
// them. A task takes its threads. Items no longer in the trash are skipped. It
// reports how many it took.
func (s *Store) Purge(ctx context.Context, reason string, items []oplog.Target) (int, error) {
	trash, err := s.Trash(ctx)
	if err != nil {
		return 0, err
	}
	archived := map[oplog.Target]bool{}
	for _, i := range trash {
		archived[oplog.Target{Entity: i.Entity, ID: i.ID}] = true
	}
	var targets []oplog.Target
	seen := map[oplog.Target]bool{}
	var add func(oplog.Target) error
	add = func(t oplog.Target) error {
		if seen[t] {
			return nil
		}
		seen[t] = true
		targets = append(targets, t)
		for _, d := range dependents[t.Entity] {
			ids, err := s.ids(ctx, d.query, t.ID)
			if err != nil {
				return err
			}
			for _, id := range ids {
				if err := add(oplog.Target{Entity: d.entity, ID: id}); err != nil {
					return err
				}
			}
		}
		return nil
	}
	n := 0
	for _, item := range items {
		if !archived[item] {
			continue
		}
		n++
		if err := add(item); err != nil {
			return 0, err
		}
	}
	if len(targets) == 0 {
		return 0, nil
	}
	// The threads go first: a failure leaves the task in the trash to try again.
	for _, t := range targets {
		if t.Entity == "task" {
			if err := s.purgeTaskThreads(ctx, t.ID); err != nil {
				return 0, err
			}
		}
	}
	return n, s.log.Purge(ctx, reason, s.now().UTC().Format(time.RFC3339Nano), targets)
}

func (s *Store) ids(ctx context.Context, query, arg string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, query, arg)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// RetentionDays is the life of an item in the trash, shared by the mesh.
func (s *Store) RetentionDays(ctx context.Context) (int, error) {
	v, err := s.Settings().Get(ctx, retentionSetting)
	if errors.Is(err, ErrNotFound) || errors.Is(err, sql.ErrNoRows) {
		return DefaultRetentionDays, nil
	}
	if err != nil {
		return 0, err
	}
	if days, err := strconv.Atoi(v.Value); err == nil && days > 0 {
		return days, nil
	}
	return DefaultRetentionDays, nil
}

// SetRetentionDays changes the life of the items, also of those already trashed.
func (s *Store) SetRetentionDays(ctx context.Context, days int) error {
	if days < 1 || days > 3650 {
		return ErrInvalid.Msgf("retention must be between 1 and 3650 days")
	}
	_, err := s.Settings().Upsert(ctx, Setting{ID: retentionSetting, Value: strconv.Itoa(days)})
	return err
}

// ApplyRetention marks for deletion what has been in the trash too long. It
// waits while a paired node cannot apply the marks. A task whose threads are
// still in use stays in the trash until they are not.
func (s *Store) ApplyRetention(ctx context.Context) error {
	ready, err := s.log.PurgeReady(ctx)
	if err != nil || !ready {
		return err
	}
	days, err := s.RetentionDays(ctx)
	if err != nil {
		return err
	}
	trash, err := s.Trash(ctx)
	if err != nil {
		return err
	}
	cutoff := s.now().Add(-time.Duration(days) * 24 * time.Hour)
	var old []oplog.Target
	for _, i := range trash {
		if at, err := time.Parse(time.RFC3339Nano, i.ArchivedAt); err != nil || !at.Before(cutoff) {
			continue
		}
		if i.Entity == "task" {
			used, err := s.taskInUse(ctx, i.ID, cutoff)
			if err != nil {
				return err
			}
			if used {
				continue
			}
		}
		old = append(old, oplog.Target{Entity: i.Entity, ID: i.ID})
	}
	_, err = s.Purge(ctx, oplog.PurgeRetention, old)
	return err
}
