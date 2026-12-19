package oplog

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/schema"
)

// Deletion for good (ADR-050). A mark is a replicated row of entity purge.
// Applying it removes the content of the target from the tables, the log and
// the snapshots. Operations keep their sequence numbers, so vectors never go
// back, but become empty ones of the redacted entity.
const (
	purgeEntity = "purge"
	redacted    = "purged"
)

// Reasons of a deletion mark.
const (
	PurgeManual    = "manual"
	PurgeRetention = "retention"
)

// Target identifies a row deleted for good.
type Target struct {
	Entity string `json:"entity"`
	ID     string `json:"id"`
}

// reference is a column that points at a purgeable row. Rows with a required
// reference to a purged one disappear; optional references are cleared.
type reference struct {
	entity, column, parent string
	required               bool
}

var references = []reference{
	{"task", "project_id", "project", false},
	{"task", "repository_id", "repository", false},
	{"thread", "project_id", "project", false},
	{"thread", "task_id", "task", false},
	{"thread", "parent_id", "thread", false},
	{"thread", "origin_id", "thread", false},
	{"thread_pull", "thread_id", "thread", true},
	{"repository", "project_id", "project", true},
	{"project_location", "project_id", "project", true},
	{"repository_location", "repository_id", "repository", true},
	{"plan", "task_id", "task", true},
	{"task_dependency", "task_id", "task", true},
	{"task_dependency", "depends_on_id", "task", true},
	{"thread_pull", "repository_id", "repository", true},
	{"skill_state", "skill_id", "skill", true},
}

func purgeID(t Target) string {
	return t.Entity + ":" + strings.ReplaceAll(t.ID, "/", "|")
}

// Purge writes a deletion mark for every target and applies them.
func (l *Log) Purge(ctx context.Context, reason, at string, targets []Target) error {
	return l.Tx(ctx, func(tx *Tx) error { return tx.Purge(reason, at, targets) })
}

// Purge is Log.Purge as part of a larger transaction.
func (tx *Tx) Purge(reason, at string, targets []Target) error {
	for _, t := range targets {
		if _, ok := schema.Lookup(t.Entity); !ok || t.Entity == purgeEntity || t.ID == "" {
			return fmt.Errorf("oplog: cannot purge %s %q", t.Entity, t.ID)
		}
		if _, err := tx.Write(purgeEntity, purgeID(t), map[string]any{
			"entity": t.Entity, "target_id": t.ID, "reason": reason, "created_at": at, "updated_at": at,
		}); err != nil {
			return err
		}
	}
	return nil
}

func (l *Log) notifyPurged(targets []Target) {
	for _, t := range targets {
		if l.OnPurge != nil {
			l.OnPurge(t)
		}
		if l.OnChange != nil {
			l.OnChange(t.Entity, t.ID)
		}
	}
}

// materializeTouched rebuilds the rows of a received batch, marks first.
func materializeTouched(ctx context.Context, tx *sql.Tx, touched map[[2]string]bool) ([]Target, error) {
	var purged []Target
	for key := range touched {
		if key[0] != purgeEntity {
			continue
		}
		if err := materialize(ctx, tx, key[0], key[1]); err != nil {
			return nil, err
		}
		t, err := enforce(ctx, tx, key[1])
		if err != nil {
			return nil, err
		}
		if t != (Target{}) {
			purged = append(purged, t)
		}
	}
	for key := range touched {
		if _, known := schema.Lookup(key[0]); !known || key[0] == purgeEntity {
			continue
		}
		mark, err := purgeClock(ctx, tx, key[0], key[1])
		if err != nil {
			return nil, err
		}
		if mark != "" {
			err = erase(ctx, tx, Target{key[0], key[1]}, mark)
		} else {
			err = materialize(ctx, tx, key[0], key[1])
		}
		if err != nil {
			return nil, err
		}
	}
	return purged, nil
}

// enforce applies the stored mark with this id.
func enforce(ctx context.Context, tx *sql.Tx, id string) (Target, error) {
	var t Target
	err := tx.QueryRowContext(ctx, `SELECT entity, target_id FROM purges WHERE id = ?`, id).Scan(&t.Entity, &t.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return Target{}, nil
	}
	if err != nil {
		return t, err
	}
	// A mark for an entity of a later version waits for the upgrade.
	if _, ok := schema.Lookup(t.Entity); !ok || t.Entity == purgeEntity {
		return Target{}, nil
	}
	mark, err := purgeClock(ctx, tx, t.Entity, t.ID)
	if err != nil {
		return t, err
	}
	if err := erase(ctx, tx, t, mark); err != nil || t.Entity != "thread" {
		return t, err
	}
	var recreated bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM threads WHERE id = ?)`, t.ID).Scan(&recreated); err != nil || recreated {
		return t, err
	}
	// A replicated unlink may already have won before the mark arrived.
	// In that case materialize sees null, but older history still points here.
	for _, column := range []string{"parent_id", "origin_id"} {
		path := "$." + column
		if _, err := tx.ExecContext(ctx, `UPDATE ops SET fields = json_set(fields, ?1, NULL)
			WHERE entity = 'thread' AND json_extract(fields, ?1) = ?2`, path, t.ID); err != nil {
			return t, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE row_snapshots SET columns = json_set(columns, ?1, NULL)
			WHERE entity = 'thread' AND json_extract(columns, ?1) = ?2`, path+".v", t.ID); err != nil {
			return t, err
		}
	}
	return t, nil
}

// purgeClock returns the clock of the mark of a row, or "" without one.
func purgeClock(ctx context.Context, tx *sql.Tx, entity, id string) (string, error) {
	var clock string
	err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(clock), '') FROM (
		SELECT o.hlc AS clock FROM purges p JOIN ops o ON o.entity = 'purge' AND o.entity_id = p.id
			WHERE p.entity = :entity AND p.target_id = :id
		UNION ALL
		SELECT s.hlc FROM purges p JOIN row_snapshots s ON s.entity = 'purge' AND s.entity_id = p.id
			WHERE p.entity = :entity AND p.target_id = :id)`,
		sql.Named("entity", entity), sql.Named("id", id)).Scan(&clock)
	return clock, err
}

// erase removes everything written to a row up to clock, keeping what a later
// creation of the same id wrote.
func erase(ctx context.Context, tx *sql.Tx, t Target, clock string) error {
	if _, err := tx.ExecContext(ctx, `UPDATE ops SET entity = ?, entity_id = '', fields = '{}', base = ''
		WHERE entity = ? AND entity_id = ? AND hlc <= ?`, redacted, t.Entity, t.ID, clock); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM row_snapshot_versions WHERE entity = ? AND entity_id = ? AND hlc <= ?`, t.Entity, t.ID, clock); err != nil {
		return err
	}
	s, err := readSnapshot(ctx, tx, t.Entity, t.ID)
	if err != nil {
		return err
	}
	if s.HLC != "" {
		for name, col := range s.Columns {
			if col.HLC <= clock {
				delete(s.Columns, name)
			}
		}
		s.Merge = slices.DeleteFunc(s.Merge, func(v snapshotVersion) bool { return v.HLC <= clock })
		if len(s.Columns) == 0 {
			if err := deleteSnapshot(ctx, tx, t.Entity, t.ID); err != nil {
				return err
			}
		} else if err := s.save(ctx, tx); err != nil {
			return err
		}
	}
	if err := deleteRow(ctx, tx, t.Entity, t.ID); err != nil {
		return err
	}
	return materialize(ctx, tx, t.Entity, t.ID)
}

func deleteSnapshot(ctx context.Context, tx *sql.Tx, entity, id string) error {
	for _, table := range []string{"row_snapshots", "row_snapshot_versions"} {
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE entity = ? AND entity_id = ?", entity, id); err != nil {
			return err
		}
	}
	return nil
}

// deleteRow removes a materialized row and rebuilds the rows pointing at it.
func deleteRow(ctx context.Context, tx *sql.Tx, entity, id string) error {
	t, _ := schema.Lookup(entity)
	keys := strings.Split(id, "/")
	if len(keys) != len(t.Key) {
		return nil
	}
	args := make([]any, len(keys))
	for i, k := range keys {
		args[i] = k
	}
	if entity == "repository" {
		if _, err := tx.ExecContext(ctx, `DELETE FROM repository_paths WHERE repository_id = ?`, id); err != nil {
			return err
		}
	}
	if entity == "thread" {
		if err := detachThread(ctx, tx, id); err != nil {
			return err
		}
	}
	res, err := tx.ExecContext(ctx, "DELETE FROM "+t.Table+" WHERE "+strings.Join(t.Key, " = ? AND ")+" = ?", args...)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	for _, ref := range references {
		if ref.parent != entity {
			continue
		}
		child, _ := schema.Lookup(ref.entity)
		rows, err := tx.QueryContext(ctx, "SELECT "+strings.Join(child.Key, " || '/' || ")+" FROM "+child.Table+" WHERE "+ref.column+" = ?", id)
		if err != nil {
			return err
		}
		var ids []string
		for rows.Next() {
			var childID string
			if err := rows.Scan(&childID); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, childID)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		for _, childID := range ids {
			if err := materialize(ctx, tx, ref.entity, childID); err != nil {
				return err
			}
		}
	}
	return nil
}

// detachThread removes what this node keeps about a thread before its row
// goes. Replicated references to it are resolved by deleteRow's references loop.
func detachThread(ctx context.Context, tx *sql.Tx, id string) error {
	for _, q := range []string{
		`DELETE FROM thread_messages WHERE thread_id = ?1`,
		`DELETE FROM thread_runtime WHERE thread_id = ?1`,
		`DELETE FROM thread_events WHERE thread_id = ?1`,
		`DELETE FROM thread_questions WHERE thread_id = ?1`,
		`DELETE FROM thread_queue WHERE thread_id = ?1`,
		`DELETE FROM thread_requests WHERE thread_id = ?1`,
		`DELETE FROM thread_browser_tabs WHERE thread_id = ?1`,
		`DELETE FROM thread_delegations WHERE parent_thread_id = ?1 OR child_thread_id = ?1`,
		`DELETE FROM thread_state WHERE thread_id = ?1`,
	} {
		if _, err := tx.ExecContext(ctx, q, id); err != nil {
			return fmt.Errorf("oplog: detach thread %s: %w", id, err)
		}
	}
	return nil
}

type clearedRef struct {
	column, target string
}

// dropPurgedRefs clears the references of a row to purged ones. It reports
// false when the row cannot exist without one of them, and the refs it cleared.
func dropPurgedRefs(ctx context.Context, tx *sql.Tx, t schema.Entity, keys []string, values map[string]any) ([]clearedRef, bool, error) {
	var cleared []clearedRef
	for _, ref := range references {
		if ref.entity != t.Name {
			continue
		}
		target, _ := values[ref.column].(string)
		if i := slices.Index(t.Key, ref.column); i >= 0 {
			target = keys[i]
		}
		if target == "" {
			continue
		}
		// A parent created again after its mark exists as a row.
		parent, _ := schema.Lookup(ref.parent)
		var gone bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM purges WHERE entity = ? AND target_id = ?) AND NOT EXISTS(SELECT 1 FROM "+
			parent.Table+" WHERE id = ?)", ref.parent, target, target).Scan(&gone); err != nil {
			return nil, false, err
		}
		if !gone {
			continue
		}
		if ref.required {
			return nil, false, nil
		}
		values[ref.column] = nil
		cleared = append(cleared, clearedRef{column: ref.column, target: target})
	}
	return cleared, true, nil
}

// clearPurgedRefs makes the cleared references authoritative in the operations
// and snapshots used to resend the row, so a peer bootstrapping later does not
// receive a link to a purged row.
func clearPurgedRefs(ctx context.Context, tx *sql.Tx, entity, id string, cleared []clearedRef) error {
	for _, ref := range cleared {
		path := "$." + ref.column
		if _, err := tx.ExecContext(ctx, `UPDATE ops SET fields = json_set(fields, ?1, json('null'))
			WHERE entity = ?2 AND entity_id = ?3 AND json_type(fields, ?1) = 'text' AND json_extract(fields, ?1) = ?4`,
			path, entity, id, ref.target); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE row_snapshots SET columns = json_set(columns, ?1, json('null'))
			WHERE entity = ?2 AND entity_id = ?3 AND json_extract(columns, ?1) = ?4`,
			path+".v", entity, id, ref.target); err != nil {
			return err
		}
	}
	return nil
}

// applyStoredPurges applies the marks received by a version of this node that
// did not understand them yet.
func (l *Log) applyStoredPurges(ctx context.Context) error {
	tx, err := l.begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT entity_id FROM (
		SELECT entity_id FROM ops WHERE entity = 'purge'
		UNION SELECT entity_id FROM row_snapshots WHERE entity = 'purge')
		WHERE entity_id NOT IN (SELECT id FROM purges)`)
	if err != nil {
		return err
	}
	touched := map[[2]string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		touched[[2]string{purgeEntity, id}] = true
	}
	if err := rows.Close(); err != nil || len(touched) == 0 {
		return err
	}
	if _, err := materializeTouched(ctx, tx, touched); err != nil {
		return err
	}
	return tx.Commit()
}

func readPurgeHorizon(ctx context.Context, tx *sql.Tx) (string, error) {
	var clock string
	err := tx.QueryRowContext(ctx, `SELECT purge_horizon FROM node_state WHERE id = 1`).Scan(&clock)
	return clock, err
}

func savePurgeHorizon(ctx context.Context, tx *sql.Tx, clock string) error {
	_, err := tx.ExecContext(ctx, `UPDATE node_state SET purge_horizon = MAX(purge_horizon, ?) WHERE id = 1`, clock)
	return err
}

// discardStale empties an edit older than the dropped marks to a row this node
// knows nothing about: it comes from a node that was away while the row was
// purged. Creations are kept, since an unsent one cannot have been purged.
func discardStale(ctx context.Context, tx *sql.Tx, op Op) (Op, error) {
	if _, known := schema.Lookup(op.Entity); !known || op.Entity == purgeEntity {
		return op, nil
	}
	horizon, err := readPurgeHorizon(ctx, tx)
	if err != nil || op.HLC > horizon {
		return op, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(op.Fields, &fields); err != nil {
		return op, err
	}
	if _, creation := fields["created_at"]; creation {
		return op, nil
	}
	var seen bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ops WHERE entity = ? AND entity_id = ?)
		OR EXISTS(SELECT 1 FROM row_snapshots WHERE entity = ? AND entity_id = ?)`,
		op.Entity, op.EntityID, op.Entity, op.EntityID).Scan(&seen)
	if err != nil || seen {
		return op, err
	}
	log.Printf("oplog: discarded an edit of the purged %s %s from node %s", op.Entity, op.EntityID, op.Node)
	op.Entity, op.EntityID, op.Fields, op.Base = redacted, "", json.RawMessage(`{}`), ""
	return op, nil
}

// dropMissing runs before installing a snapshot of a node that has dropped
// marks. A local row whose history the sender covers, but does not carry, was
// purged while this node was away.
func dropMissing(ctx context.Context, tx *sql.Tx, batch SnapshotBatch) error {
	present := map[Target]bool{}
	for _, row := range batch.Rows {
		present[Target{row.Entity, row.ID}] = true
	}
	for _, op := range batch.Ops {
		var fields map[string]json.RawMessage
		if json.Unmarshal(op.Fields, &fields) == nil && fields["created_at"] != nil {
			present[Target{op.Entity, op.EntityID}] = true
		}
	}
	covered, err := json.Marshal(batch.Horizon)
	if err != nil {
		return err
	}
	known, err := knownEntities()
	if err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `WITH covered AS (SELECT key AS node, value AS seq FROM json_each(?1)),
	history AS (
		SELECT entity, entity_id FROM ops o JOIN covered c ON c.node = o.node_id AND o.seq <= c.seq
		UNION
		SELECT s.entity, s.entity_id FROM row_snapshots s WHERE NOT EXISTS (
			SELECT 1 FROM json_each(s.horizon) h WHERE h.value > COALESCE((SELECT seq FROM covered WHERE node = h.key), 0))
	)
	SELECT entity, entity_id FROM history h
	WHERE entity IN (SELECT value FROM json_each(?2)) AND entity NOT IN ('purge', 'purged')
	AND NOT EXISTS (SELECT 1 FROM ops o WHERE o.entity = h.entity AND o.entity_id = h.entity_id
		AND json_type(o.fields, '$.created_at') IS NOT NULL
		AND o.seq > COALESCE((SELECT seq FROM covered WHERE node = o.node_id), 0))`, string(covered), known)
	if err != nil {
		return err
	}
	var missing []Target
	for rows.Next() {
		var t Target
		if err := rows.Scan(&t.Entity, &t.ID); err != nil {
			rows.Close()
			return err
		}
		if !present[t] {
			missing = append(missing, t)
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, t := range missing {
		if err := erase(ctx, tx, t, "￿"); err != nil {
			return err
		}
	}
	return nil
}

// PendingPurge is a mark still waiting to be dropped.
type PendingPurge struct {
	Entity   string `json:"entity"`
	TargetID string `json:"target_id"`
	Reason   string `json:"reason"`
	At       string `json:"at"`
	// Waiting holds the paired nodes that have not confirmed it.
	Waiting []string `json:"waiting"`
}

type activePeer struct {
	id, name string
	purges   bool
	vector   Vector
}

// activePeers are those compaction waits for (ADR-041).
func activePeers(ctx context.Context, tx *sql.Tx, cutoff string) ([]activePeer, error) {
	rows, err := tx.QueryContext(ctx, `SELECT p.node_id, p.name, COALESCE(json_extract(p.info, '$.purges'), 0), COALESCE(v.vector, '{}')
		FROM peers p LEFT JOIN peer_vectors v USING (node_id)
		WHERE p.revoked_at IS NULL AND p.disabled_at IS NULL AND (v.node_id IS NULL OR julianday(v.synced_at) >= julianday(?))
		ORDER BY p.name`, cutoff)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []activePeer
	for rows.Next() {
		var p activePeer
		var vector string
		if err := rows.Scan(&p.id, &p.name, &p.purges, &vector); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(vector), &p.vector); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

type mark struct {
	PendingPurge
	id, clock string
	compacted bool
}

func readMarks(ctx context.Context, tx *sql.Tx, peers []activePeer) ([]mark, error) {
	rows, err := tx.QueryContext(ctx, `SELECT p.id, p.entity, p.target_id, p.reason, p.created_at,
		COALESCE(s.horizon, '{}'), COALESCE(s.hlc, ''),
		(SELECT json_group_array(json_array(o.node_id, o.seq)) FROM ops o WHERE o.entity = 'purge' AND o.entity_id = p.id)
		FROM purges p LEFT JOIN row_snapshots s ON s.entity = 'purge' AND s.entity_id = p.id
		ORDER BY p.created_at, p.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []mark
	for rows.Next() {
		var m mark
		var horizon, tail string
		if err := rows.Scan(&m.id, &m.Entity, &m.TargetID, &m.Reason, &m.At, &horizon, &m.clock, &tail); err != nil {
			return nil, err
		}
		need := Vector{}
		var ops [][2]any
		if err := json.Unmarshal([]byte(horizon), &need); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(tail), &ops); err != nil {
			return nil, err
		}
		m.compacted = len(ops) == 0
		for _, op := range ops {
			node, _ := op[0].(string)
			seq, _ := op[1].(float64)
			need[node] = max(need[node], int64(seq))
		}
		m.Waiting = []string{}
		for _, p := range peers {
			if !p.purges || !p.vector.Covers(need) {
				m.Waiting = append(m.Waiting, p.name)
			}
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// collectPurges drops the marks every active peer has applied, once compacted:
// a node away longer than that starts again from snapshots.
func (l *Log) collectPurges(ctx context.Context, cutoff string) error {
	tx, err := l.begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	peers, err := activePeers(ctx, tx, cutoff)
	if err != nil {
		return err
	}
	marks, err := readMarks(ctx, tx, peers)
	if err != nil {
		return err
	}
	for _, m := range marks {
		if !m.compacted || len(m.Waiting) > 0 {
			continue
		}
		if err := deleteSnapshot(ctx, tx, purgeEntity, m.id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM purges WHERE id = ?`, m.id); err != nil {
			return err
		}
		if err := savePurgeHorizon(ctx, tx, m.clock); err != nil {
			return err
		}
	}
	return tx.Commit()
}
