package data

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/schema"
)

// ProjectSlug returns the slug of a project, or "" if not found.
func (s *Store) ProjectSlug(ctx context.Context, projectID string) (string, error) {
	p, err := s.Projects().Get(ctx, projectID)
	if err != nil {
		return "", err
	}
	return p.Slug, nil
}

// ProjectRepository returns the first repository of a project, or an empty id.
func (s *Store) ProjectRepository(ctx context.Context, projectID string) (string, error) {
	repos, err := s.Repositories().List(ctx, Filter{Fields: Fields{"project_id": projectID}, Limit: 1})
	if err != nil || len(repos) == 0 {
		return "", err
	}
	return repos[0].ID, nil
}

// RepositoryPath returns where this node keeps a repository cloned. The path
// is local: it never replicates.
func (s *Store) RepositoryPath(ctx context.Context, repositoryID string) (string, error) {
	var path string
	err := s.db.QueryRowContext(ctx, `SELECT path FROM repository_paths WHERE repository_id = ?`, repositoryID).Scan(&path)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return path, err
}

// RepositoryPaths returns every local path, by repository id.
func (s *Store) RepositoryPaths(ctx context.Context) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT repository_id, path FROM repository_paths`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var id, path string
		if err = rows.Scan(&id, &path); err != nil {
			return nil, err
		}
		out[id] = path
	}
	return out, rows.Err()
}

// SetRepositoryPath records the local clone of a repository; an empty path
// forgets it. The path must be a git checkout.
func (s *Store) SetRepositoryPath(ctx context.Context, repositoryID, path string) error {
	if _, err := s.Repositories().Get(ctx, repositoryID); err != nil {
		return err
	}
	if path == "" {
		if _, err := s.db.ExecContext(ctx, `DELETE FROM repository_paths WHERE repository_id = ?`, repositoryID); err != nil {
			return err
		}
		if err := s.RepositoryLocations().Archive(ctx, repositoryID+"/"+s.log.Node()); !errors.Is(err, ErrNotFound) {
			return err
		}
		return nil
	}
	path = filepath.Clean(path)
	if _, err := os.Stat(filepath.Join(path, ".git")); err != nil {
		return ErrInvalid.Msgf("not a git checkout: %s", path)
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO repository_paths(repository_id, path, updated_at) VALUES (?, ?, ?)
		ON CONFLICT(repository_id) DO UPDATE SET path = excluded.path, updated_at = excluded.updated_at`,
		repositoryID, path, time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return err
	}
	return s.publishLocation(ctx, repositoryID, path)
}

// publishLocation tells the other nodes where this node keeps a repository.
func (s *Store) publishLocation(ctx context.Context, repositoryID, path string) error {
	current, err := s.RepositoryLocations().Get(ctx, repositoryID+"/"+s.log.Node())
	if err == nil && current.Path == path {
		return nil
	}
	_, err = s.RepositoryLocations().Upsert(ctx, RepositoryLocation{RepositoryID: repositoryID, NodeID: s.log.Node(), Path: path})
	return err
}

// PublishLocations publishes the local paths that the other nodes do not
// know yet, such as those saved before locations replicated.
func (s *Store) PublishLocations(ctx context.Context) error {
	paths, err := s.RepositoryPaths(ctx)
	if err != nil {
		return err
	}
	for id, path := range paths {
		if err = s.publishLocation(ctx, id, path); err != nil {
			return err
		}
	}
	return nil
}

// ProjectPath resolves a folder on this node. A folder on another node
// must never silently turn into a scratch workspace.
func (s *Store) ProjectPath(ctx context.Context, id string) (string, error) {
	rows, err := s.ProjectLocations().ListAll(ctx, Filter{Fields: Fields{"project_id": id}})
	if err != nil {
		return "", err
	}
	for _, row := range rows {
		if row.NodeID == s.log.Node() {
			if info, err := os.Stat(row.Path); err != nil || !info.IsDir() {
				return "", ErrInvalid.Msgf("project folder unavailable: %s", row.Path)
			}
			return row.Path, nil
		}
	}
	if len(rows) > 0 {
		return "", ErrInvalid.Msgf("project has no folder on this node")
	}
	return "", nil
}

func (s *Store) SetProjectPath(ctx context.Context, id, path string) error {
	if _, err := s.Projects().Get(ctx, id); err != nil {
		return err
	}
	if repo, err := s.ProjectRepository(ctx, id); err != nil {
		return err
	} else if repo != "" {
		return ErrInvalid.Msgf("use the repository path for this project")
	}
	if !filepath.IsAbs(path) {
		return ErrInvalid.Msgf("absolute project folder required")
	}
	if info, err := os.Stat(path); err != nil || !info.IsDir() {
		return ErrInvalid.Msgf("project folder unavailable: %s", path)
	}
	_, err := s.ProjectLocations().Upsert(ctx, ProjectLocation{ProjectID: id, NodeID: s.log.Node(), Path: filepath.Clean(path)})
	return err
}

// CreateFolderProject publishes the project and its first folder together.
func (s *Store) CreateFolderProject(ctx context.Context, p Project, path string) (Project, error) {
	return s.Projects().save(ctx, p, false, func(tx *oplog.Tx, saved Project) error {
		spec, _ := schema.Lookup("project_location")
		_, err := s.ProjectLocations().insert(ctx, tx, spec, saved.ID+"/"+s.log.Node(), Fields{"path": path})
		return err
	})
}
