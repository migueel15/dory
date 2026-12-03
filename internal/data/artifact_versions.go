package data

import (
	"context"
	"database/sql"
	"errors"
)

// ArtifactVersion is a local snapshot of an artifact at one revision.
type ArtifactVersion struct {
	ArtifactID string `json:"artifact_id"`
	Revision   int64  `json:"revision"`
	Title      string `json:"title"`
	Body       string `json:"body"`
	Author     string `json:"author"`
	CreatedAt  string `json:"created_at"`
}

// ArtifactVersions stores local version snapshots derived from artifact writes.
type ArtifactVersions struct{ db *sql.DB }

func (s *Store) ArtifactVersions() ArtifactVersions { return ArtifactVersions{s.db} }

// Record saves or updates the snapshot for an artifact's current revision.
func (v ArtifactVersions) Record(ctx context.Context, a Artifact) error {
	ts := a.UpdatedAt
	if ts == "" {
		ts = a.CreatedAt
	}
	_, err := v.db.ExecContext(ctx, `
		INSERT INTO artifact_versions(artifact_id, revision, title, body, author, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(artifact_id, revision) DO UPDATE SET
			title = excluded.title,
			body = excluded.body,
			author = excluded.author,
			created_at = excluded.created_at`,
		a.ID, a.Revision, a.Title, a.Body, a.Author, ts)
	return err
}

// RecordIfMissing inserts a snapshot only if that (artifact_id, revision) is not
// yet recorded, preserving any earlier timestamp.
func (v ArtifactVersions) RecordIfMissing(ctx context.Context, a Artifact) error {
	ts := a.UpdatedAt
	if ts == "" {
		ts = a.CreatedAt
	}
	_, err := v.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO artifact_versions(artifact_id, revision, title, body, author, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`,
		a.ID, a.Revision, a.Title, a.Body, a.Author, ts)
	return err
}

// List returns all recorded versions of an artifact ordered by revision ascending.
func (v ArtifactVersions) List(ctx context.Context, artifactID string) ([]ArtifactVersion, error) {
	rows, err := v.db.QueryContext(ctx, `
		SELECT artifact_id, revision, title, body, author, created_at
		FROM artifact_versions
		WHERE artifact_id = ?
		ORDER BY revision ASC`, artifactID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ArtifactVersion{}
	for rows.Next() {
		var row ArtifactVersion
		if err := rows.Scan(&row.ArtifactID, &row.Revision, &row.Title, &row.Body, &row.Author, &row.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// Get returns one recorded version of an artifact.
func (v ArtifactVersions) Get(ctx context.Context, artifactID string, revision int64) (ArtifactVersion, error) {
	var row ArtifactVersion
	err := v.db.QueryRowContext(ctx, `
		SELECT artifact_id, revision, title, body, author, created_at
		FROM artifact_versions
		WHERE artifact_id = ? AND revision = ?`, artifactID, revision).
		Scan(&row.ArtifactID, &row.Revision, &row.Title, &row.Body, &row.Author, &row.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return row, ErrNotFound.Msgf("artifact %q revision %d", artifactID, revision)
	}
	return row, err
}
