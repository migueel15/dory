package data

import (
	"context"
	"database/sql"
)

// ThreadArtifactSummaries returns active documents without their bodies.
// Counts include active links from all threads. The caller must close the rows.
func (s *Store) ThreadArtifactSummaries(ctx context.Context, threadID string) (*sql.Rows, error) {
	return s.readDB().QueryContext(ctx, `
		SELECT a.id, a.kind, a.title, a.project_id, a.revision, a.author,
		       json(a.metadata), a.created_at, a.updated_at,
		       (SELECT count(*) FROM artifact_links AS links
		        WHERE links.artifact_id = a.id AND links.archived_at IS NULL)
		FROM artifact_links AS l
		JOIN artifacts AS a ON a.id = l.artifact_id
		WHERE l.thread_id = ? AND l.archived_at IS NULL AND a.archived_at IS NULL
		ORDER BY a.created_at, a.id`, threadID)
}
