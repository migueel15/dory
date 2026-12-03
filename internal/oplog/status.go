package oplog

import (
	"context"
	"time"
)

// compactionWindow is how long an absent peer holds compaction back.
const compactionWindow = 30 * 24 * time.Hour

// PeerLag describes a paired node that holds back compaction or marks.
type PeerLag struct {
	Node string `json:"node"`
	Name string `json:"name"`
	// Pending counts the operations it has not confirmed.
	Pending  int64  `json:"pending"`
	SyncedAt string `json:"synced_at"`
	// Outdated nodes do not apply deletion marks.
	Outdated bool `json:"outdated"`
}

// Status summarizes what the log is keeping.
type Status struct {
	Ops           int64          `json:"ops"`
	OpsBytes      int64          `json:"ops_bytes"`
	Snapshots     int64          `json:"snapshots"`
	SnapshotBytes int64          `json:"snapshot_bytes"`
	Purges        []PendingPurge `json:"purges"`
	Peers         []PeerLag      `json:"peers"`
}

// Status reads the size of the log and what keeps it from shrinking.
func (l *Log) Status(ctx context.Context) (Status, error) {
	out := Status{Purges: []PendingPurge{}, Peers: []PeerLag{}}
	tx, err := l.db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(length(CAST(fields AS blob))), 0) FROM ops`).Scan(&out.Ops, &out.OpsBytes); err != nil {
		return out, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM row_snapshots),
		(SELECT COALESCE(SUM(length(CAST(columns AS blob)) + length(CAST(merge AS blob))), 0) FROM row_snapshots)
		+ (SELECT COALESCE(SUM(length(CAST(text AS blob))), 0) FROM row_snapshot_versions)`).Scan(&out.Snapshots, &out.SnapshotBytes); err != nil {
		return out, err
	}
	cutoff := time.Now().UTC().Add(-compactionWindow).Format(time.RFC3339Nano)
	peers, err := activePeers(ctx, tx, cutoff)
	if err != nil {
		return out, err
	}
	marks, err := readMarks(ctx, tx, peers)
	if err != nil {
		return out, err
	}
	for _, m := range marks {
		out.Purges = append(out.Purges, m.PendingPurge)
	}
	for _, p := range peers {
		lag := PeerLag{Node: p.id, Name: p.name, Outdated: !p.purges}
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ops o WHERE o.seq > COALESCE((SELECT value FROM json_each(?) WHERE key = o.node_id), 0)`,
			mustVectorJSON(p.vector)).Scan(&lag.Pending); err != nil {
			return out, err
		}
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT synced_at FROM peer_vectors WHERE node_id = ?), '')`, p.id).Scan(&lag.SyncedAt); err != nil {
			return out, err
		}
		out.Peers = append(out.Peers, lag)
	}
	return out, nil
}

// PurgeReady reports whether every active peer applies deletion marks.
func (l *Log) PurgeReady(ctx context.Context) (bool, error) {
	status, err := l.Status(ctx)
	if err != nil {
		return false, err
	}
	for _, p := range status.Peers {
		if p.Outdated {
			return false, nil
		}
	}
	return true, nil
}
