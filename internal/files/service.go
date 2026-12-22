package files

import (
	"context"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
)

// Git answers what git knows of a folder; a folder that is not a repository
// answers empty, never an error.
type Git interface {
	Status(ctx context.Context, root string) (StatusResult, error)
	Ignored(ctx context.Context, root string, paths []string) (map[string]bool, error)
	Show(ctx context.Context, root, ref, path string) ([]byte, bool, error)
	Base(ctx context.Context, root, against string) (string, error)
}

// Searcher finds text in the files of a folder.
type Searcher interface {
	Search(ctx context.Context, root string, q SearchQuery) (SearchResult, error)
}

// Subscriber streams filesystem change events for a root directory.
type Subscriber interface {
	Subscribe(root string) (<-chan Event, func(), error)
	Close() error
}

// Service is the facade used by the HTTP API for thread file operations.
type Service struct {
	Dir      func(ctx context.Context, threadID string) (string, error)
	Git      Git
	Searcher Searcher
	Watch    Subscriber
}

func (s *Service) root(ctx context.Context, threadID string) (*Root, error) {
	if s.Dir == nil {
		return nil, apperr.New(apperr.Unavailable, "files service not configured")
	}
	dir, err := s.Dir(ctx, threadID)
	if err != nil {
		return nil, err
	}
	return NewRoot(dir)
}

// List returns the sorted entries of rel inside the thread's workspace.
func (s *Service) List(ctx context.Context, threadID, rel string) ([]Entry, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return nil, err
	}
	entries, err := listDir(r, rel)
	if err != nil {
		return nil, err
	}
	if s.Git != nil && len(entries) > 0 {
		paths := make([]string, len(entries))
		for i, e := range entries {
			if e.Kind == "dir" {
				paths[i] = e.Path + "/"
			} else {
				paths[i] = e.Path
			}
		}
		if ignored, err := s.Git.Ignored(ctx, r.Dir(), paths); err == nil {
			for i := range entries {
				if ignored[entries[i].Path] || ignored[entries[i].Path+"/"] {
					entries[i].Ignored = true
				}
			}
		}
	}
	return entries, nil
}

// Read returns the content and metadata of a file. An absolute path, or one
// under ~, can name any file of the computer: outside the workspace it is
// read-only, and it works in a thread without a folder.
func (s *Service) Read(ctx context.Context, threadID, path string) (File, error) {
	r, rootErr := s.root(ctx, threadID)
	if abs, ok := absolutePath(path); ok {
		if rootErr == nil {
			if rel, ok := r.relative(abs); ok {
				return readFile(r, rel)
			}
		}
		f, err := readOutside(abs)
		if rootErr == nil && apperr.CodeOf(err) == apperr.NotFound {
			// "/docs/a.md" may be written from the root of the repository.
			if f, relErr := readFile(r, strings.TrimLeft(filepath.ToSlash(path), "/")); relErr == nil {
				return f, nil
			}
		}
		return f, err
	}
	if rootErr != nil {
		return File{}, rootErr
	}
	return readFile(r, strings.TrimLeft(path, "/"))
}

// Write atomically writes content to rel if expectedVersion matches.
func (s *Service) Write(ctx context.Context, threadID, rel, content, expectedVersion string) (File, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return File{}, err
	}
	if abs, ok := absolutePath(rel); ok {
		if inside, ok := r.relative(abs); ok {
			rel = inside
		}
	}
	return writeFile(r, rel, content, expectedVersion)
}

// Create creates a new empty file or directory at rel.
func (s *Service) Create(ctx context.Context, threadID, rel, kind string) (Entry, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return Entry{}, err
	}
	return createEntry(r, rel, kind)
}

// Move renames or moves an entry inside the workspace.
func (s *Service) Move(ctx context.Context, threadID, fromRel, toRel string) (Entry, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return Entry{}, err
	}
	return moveEntry(r, fromRel, toRel)
}

// Delete removes a file or directory (recursively) inside the workspace.
func (s *Service) Delete(ctx context.Context, threadID, rel string) error {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return err
	}
	return deleteEntry(r, rel)
}

// Status returns git status for the thread's workspace.
func (s *Service) Status(ctx context.Context, threadID string) (StatusResult, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return StatusResult{}, err
	}
	if s.Git == nil {
		return StatusResult{Entries: []StatusEntry{}}, nil
	}
	return s.Git.Status(ctx, r.Dir())
}

// Original returns the baseline content of rel at base (HEAD or merge-base).
func (s *Service) Original(ctx context.Context, threadID, rel, against string) (Original, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return Original{}, err
	}
	abs, err := r.Resolve(rel)
	if err != nil {
		return Original{}, err
	}
	canonRel, err := r.Rel(abs)
	if err != nil {
		return Original{}, err
	}
	if s.Git == nil {
		return Original{Base: "HEAD"}, nil
	}
	base, err := s.Git.Base(ctx, r.Dir(), against)
	if err != nil || base == "" {
		return Original{Base: "HEAD"}, nil
	}
	data, exists, err := s.Git.Show(ctx, r.Dir(), base, canonRel)
	if err != nil {
		return Original{}, err
	}
	if !exists {
		return Original{Exists: false, Base: base}, nil
	}
	if IsBinary(data) {
		return Original{Exists: true, Base: base, Binary: true}, nil
	}
	return Original{Content: string(data), Exists: true, Base: base}, nil
}

// Search searches for text across the thread's workspace.
func (s *Service) Search(ctx context.Context, threadID string, q SearchQuery) (SearchResult, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return SearchResult{}, err
	}
	if s.Searcher == nil {
		return SearchResult{Files: []SearchFile{}}, nil
	}
	return s.Searcher.Search(ctx, r.Dir(), q)
}

// Subscribe streams filesystem events for the thread's workspace.
func (s *Service) Subscribe(ctx context.Context, threadID string) (<-chan Event, func(), error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return nil, nil, err
	}
	if s.Watch == nil {
		return nil, nil, apperr.New(apperr.Unavailable, "file watcher not configured")
	}
	return s.Watch.Subscribe(r.Dir())
}

// Close releases any underlying watcher resources.
func (s *Service) Close() error {
	if s.Watch != nil {
		return s.Watch.Close()
	}
	return nil
}
