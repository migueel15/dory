package data

import (
	"bytes"
	"compress/flate"
	"context"
	"database/sql"
	"errors"
	"io"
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
// Bodies are kept deflated in body_z; rows written before that column existed
// keep a plain body until CompressLegacy rewrites them.
type ArtifactVersions struct{ db *sql.DB }

func (s *Store) ArtifactVersions() ArtifactVersions { return ArtifactVersions{s.db} }

func deflate(body string) ([]byte, error) {
	var b bytes.Buffer
	w, err := flate.NewWriter(&b, flate.DefaultCompression)
	if err != nil {
		return nil, err
	}
	if _, err := io.WriteString(w, body); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func inflate(z []byte) (string, error) {
	raw, err := io.ReadAll(flate.NewReader(bytes.NewReader(z)))
	return string(raw), err
}

func versionTime(a Artifact) string {
	if a.UpdatedAt != "" {
		return a.UpdatedAt
	}
	return a.CreatedAt
}

// Record saves or updates the snapshot for an artifact's current revision.
func (v ArtifactVersions) Record(ctx context.Context, a Artifact) error {
	z, err := deflate(a.Body)
	if err != nil {
		return err
	}
	_, err = v.db.ExecContext(ctx, `
		INSERT INTO artifact_versions(artifact_id, revision, title, body, body_z, author, created_at)
		VALUES (?, ?, ?, '', ?, ?, ?)
		ON CONFLICT(artifact_id, revision) DO UPDATE SET
			title = excluded.title,
			body = '',
			body_z = excluded.body_z,
			author = excluded.author,
			created_at = excluded.created_at`,
		a.ID, a.Revision, a.Title, z, a.Author, versionTime(a))
	return err
}

// RecordIfMissing inserts a snapshot only if that (artifact_id, revision) is not
// yet recorded, preserving any earlier timestamp.
func (v ArtifactVersions) RecordIfMissing(ctx context.Context, a Artifact) error {
	z, err := deflate(a.Body)
	if err != nil {
		return err
	}
	_, err = v.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO artifact_versions(artifact_id, revision, title, body, body_z, author, created_at)
		VALUES (?, ?, ?, '', ?, ?, ?)`,
		a.ID, a.Revision, a.Title, z, a.Author, versionTime(a))
	return err
}

const versionColumns = `artifact_id, revision, title, body, body_z, author, created_at`

func scanVersion(scanner interface{ Scan(...any) error }) (ArtifactVersion, error) {
	var row ArtifactVersion
	var z []byte
	if err := scanner.Scan(&row.ArtifactID, &row.Revision, &row.Title, &row.Body, &z, &row.Author, &row.CreatedAt); err != nil {
		return row, err
	}
	if z != nil {
		body, err := inflate(z)
		if err != nil {
			return row, err
		}
		row.Body = body
	}
	return row, nil
}

// List returns all recorded versions of an artifact ordered by revision ascending.
func (v ArtifactVersions) List(ctx context.Context, artifactID string) ([]ArtifactVersion, error) {
	rows, err := v.db.QueryContext(ctx, `SELECT `+versionColumns+` FROM artifact_versions
		WHERE artifact_id = ? ORDER BY revision ASC`, artifactID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ArtifactVersion{}
	for rows.Next() {
		row, err := scanVersion(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// Get returns one recorded version of an artifact.
func (v ArtifactVersions) Get(ctx context.Context, artifactID string, revision int64) (ArtifactVersion, error) {
	row, err := scanVersion(v.db.QueryRowContext(ctx, `SELECT `+versionColumns+` FROM artifact_versions
		WHERE artifact_id = ? AND revision = ?`, artifactID, revision))
	if errors.Is(err, sql.ErrNoRows) {
		return row, ErrNotFound.Msgf("artifact %q revision %d", artifactID, revision)
	}
	return row, err
}

// VersionStamp is a recorded version without its body.
type VersionStamp struct {
	Revision  int64
	Author    string
	CreatedAt string
}

// Before returns up to n recorded versions older than revision, the newest first.
func (v ArtifactVersions) Before(ctx context.Context, artifactID string, revision int64, n int) ([]VersionStamp, error) {
	rows, err := v.db.QueryContext(ctx, `SELECT revision, author, created_at FROM artifact_versions
		WHERE artifact_id = ? AND revision < ? ORDER BY revision DESC LIMIT ?`, artifactID, revision, n)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VersionStamp{}
	for rows.Next() {
		var s VersionStamp
		if err := rows.Scan(&s.Revision, &s.Author, &s.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// Delete drops one recorded version.
func (v ArtifactVersions) Delete(ctx context.Context, artifactID string, revision int64) error {
	_, err := v.db.ExecContext(ctx, `DELETE FROM artifact_versions WHERE artifact_id = ? AND revision = ?`, artifactID, revision)
	return err
}

// DeleteAll drops every recorded version of an artifact.
func (v ArtifactVersions) DeleteAll(ctx context.Context, artifactID string) error {
	_, err := v.db.ExecContext(ctx, `DELETE FROM artifact_versions WHERE artifact_id = ?`, artifactID)
	return err
}

// Prune applies the retention of the history: it drops the versions of
// artifacts that no longer exist and, of the others, every version except the
// current revision that is older than before or beyond the newest keep. The
// current revision of every artifact always stays.
func (v ArtifactVersions) Prune(ctx context.Context, before string, keep int) (int64, error) {
	res, err := v.db.ExecContext(ctx, `DELETE FROM artifact_versions WHERE rowid IN (
		SELECT v.rowid FROM (
			SELECT rowid, artifact_id, revision, created_at,
				ROW_NUMBER() OVER (PARTITION BY artifact_id ORDER BY revision DESC) AS n
			FROM artifact_versions) AS v
		LEFT JOIN artifacts a ON a.id = v.artifact_id
		WHERE a.id IS NULL
			OR (v.revision <> a.revision AND (julianday(v.created_at) < julianday(?1) OR v.n > ?2)))`,
		before, keep)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

// CompressLegacy deflates up to limit rows still stored as plain text and
// reports how many it rewrote.
func (v ArtifactVersions) CompressLegacy(ctx context.Context, limit int) (int, error) {
	rows, err := v.db.QueryContext(ctx, `SELECT artifact_id, revision, body FROM artifact_versions
		WHERE body_z IS NULL LIMIT ?`, limit)
	if err != nil {
		return 0, err
	}
	type legacy struct {
		id   string
		rev  int64
		body string
	}
	var todo []legacy
	for rows.Next() {
		var l legacy
		if err := rows.Scan(&l.id, &l.rev, &l.body); err != nil {
			rows.Close()
			return 0, err
		}
		todo = append(todo, l)
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	for _, l := range todo {
		z, err := deflate(l.body)
		if err != nil {
			return 0, err
		}
		if _, err := v.db.ExecContext(ctx, `UPDATE artifact_versions SET body = '', body_z = ?
			WHERE artifact_id = ? AND revision = ? AND body_z IS NULL`, z, l.id, l.rev); err != nil {
			return 0, err
		}
	}
	return len(todo), nil
}

// Bytes is the space the stored bodies take.
func (v ArtifactVersions) Bytes(ctx context.Context) (int64, error) {
	var n int64
	err := v.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(length(CAST(body AS blob)) + COALESCE(length(body_z), 0)), 0)
		FROM artifact_versions`).Scan(&n)
	return n, err
}
