package files

import (
	"context"

	"github.com/migueel15/dory/internal/apperr"
)

// Git answers what git knows of a folder; a folder that is not a repository
// answers empty, never an error.
type Git interface {
	Status(ctx context.Context, root string) (StatusResult, error)
	Ignored(ctx context.Context, root string, paths []string) (map[string]bool, error)
	Show(ctx context.Context, root, ref, path string) ([]byte, bool, error)
	Base(ctx context.Context, root, against string) (string, error)
	EolWarning(ctx context.Context, root, rel string, content []byte) string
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

// Service is the facade used by the HTTP API for thread and project file operations.
type Service struct {
	Dir        func(ctx context.Context, threadID string) (string, error)
	ProjectDir func(ctx context.Context, projectID string) (string, error)
	Git        Git
	Searcher   Searcher
	Watch      Subscriber
}

func (s *Service) root(ctx context.Context, threadID string) (*Root, error) {
	return s.rootFrom(ctx, threadID, s.Dir)
}

func (s *Service) projectRoot(ctx context.Context, projectID string) (*Root, error) {
	return s.rootFrom(ctx, projectID, s.ProjectDir)
}

func (s *Service) rootFrom(ctx context.Context, id string, resolve func(context.Context, string) (string, error)) (*Root, error) {
	if resolve == nil {
		return nil, apperr.New(apperr.Unavailable, "files service not configured")
	}
	dir, err := resolve(ctx, id)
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
	return s.listIn(ctx, r, rel)
}

// ListProject returns the sorted entries of rel inside the project's folder.
func (s *Service) ListProject(ctx context.Context, projectID, rel string) ([]Entry, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return nil, err
	}
	return s.listIn(ctx, r, rel)
}

func (s *Service) listIn(ctx context.Context, r *Root, rel string) ([]Entry, error) {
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

// Read returns the content and metadata of a file.
func (s *Service) Read(ctx context.Context, threadID, rel string) (File, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return File{}, err
	}
	return s.readIn(r, rel)
}

// ReadProject returns the content and metadata of a file in the project folder.
func (s *Service) ReadProject(ctx context.Context, projectID, rel string) (File, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return File{}, err
	}
	return s.readIn(r, rel)
}

func (s *Service) readIn(r *Root, rel string) (File, error) {
	return readFile(r, rel)
}

// Write atomically writes content to rel if expectedVersion matches.
func (s *Service) Write(ctx context.Context, threadID, rel, content, expectedVersion string) (File, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return File{}, err
	}
	return s.writeIn(r, rel, content, expectedVersion)
}

// WriteProject atomically writes content to rel if expectedVersion matches.
func (s *Service) WriteProject(ctx context.Context, projectID, rel, content, expectedVersion string) (File, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return File{}, err
	}
	return s.writeIn(r, rel, content, expectedVersion)
}

func (s *Service) writeIn(r *Root, rel, content, expectedVersion string) (File, error) {
	return writeFile(r, rel, content, expectedVersion)
}

// Create creates a new empty file or directory at rel.
func (s *Service) Create(ctx context.Context, threadID, rel, kind string) (Entry, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return Entry{}, err
	}
	return s.createIn(r, rel, kind)
}

// CreateProject creates a new empty file or directory in the project folder.
func (s *Service) CreateProject(ctx context.Context, projectID, rel, kind string) (Entry, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return Entry{}, err
	}
	return s.createIn(r, rel, kind)
}

func (s *Service) createIn(r *Root, rel, kind string) (Entry, error) {
	return createEntry(r, rel, kind)
}

// Move renames or moves an entry inside the workspace.
func (s *Service) Move(ctx context.Context, threadID, fromRel, toRel string) (Entry, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return Entry{}, err
	}
	return s.moveIn(r, fromRel, toRel)
}

// MoveProject moves an entry inside the project folder.
func (s *Service) MoveProject(ctx context.Context, projectID, fromRel, toRel string) (Entry, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return Entry{}, err
	}
	return s.moveIn(r, fromRel, toRel)
}

func (s *Service) moveIn(r *Root, fromRel, toRel string) (Entry, error) {
	return moveEntry(r, fromRel, toRel)
}

// Delete removes a file or directory (recursively) inside the workspace.
func (s *Service) Delete(ctx context.Context, threadID, rel string) error {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return err
	}
	return s.deleteIn(r, rel)
}

// DeleteProject removes a file or directory (recursively) in the project folder.
func (s *Service) DeleteProject(ctx context.Context, projectID, rel string) error {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return err
	}
	return s.deleteIn(r, rel)
}

func (s *Service) deleteIn(r *Root, rel string) error {
	return deleteEntry(r, rel)
}

// Status returns git status for the thread's workspace.
func (s *Service) Status(ctx context.Context, threadID string) (StatusResult, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return StatusResult{}, err
	}
	return s.statusIn(ctx, r)
}

// StatusProject returns git status for the project's folder.
func (s *Service) StatusProject(ctx context.Context, projectID string) (StatusResult, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return StatusResult{}, err
	}
	return s.statusIn(ctx, r)
}

func (s *Service) statusIn(ctx context.Context, r *Root) (StatusResult, error) {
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
	return s.originalIn(ctx, r, rel, against)
}

// OriginalProject returns baseline content for a file in the project folder.
func (s *Service) OriginalProject(ctx context.Context, projectID, rel, against string) (Original, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return Original{}, err
	}
	return s.originalIn(ctx, r, rel, against)
}

func (s *Service) originalIn(ctx context.Context, r *Root, rel, against string) (Original, error) {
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
	return Original{Content: string(data), Exists: true, Base: base, EolWarning: s.Git.EolWarning(ctx, r.Dir(), canonRel, data)}, nil
}

// Search searches for text across the thread's workspace.
func (s *Service) Search(ctx context.Context, threadID string, q SearchQuery) (SearchResult, error) {
	r, err := s.root(ctx, threadID)
	if err != nil {
		return SearchResult{}, err
	}
	return s.searchIn(ctx, r, q)
}

// SearchProject searches for text across the project's folder.
func (s *Service) SearchProject(ctx context.Context, projectID string, q SearchQuery) (SearchResult, error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return SearchResult{}, err
	}
	return s.searchIn(ctx, r, q)
}

func (s *Service) searchIn(ctx context.Context, r *Root, q SearchQuery) (SearchResult, error) {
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
	return s.subscribeIn(r)
}

// SubscribeProject streams filesystem events for the project's folder.
func (s *Service) SubscribeProject(ctx context.Context, projectID string) (<-chan Event, func(), error) {
	r, err := s.projectRoot(ctx, projectID)
	if err != nil {
		return nil, nil, err
	}
	return s.subscribeIn(r)
}

func (s *Service) subscribeIn(r *Root) (<-chan Event, func(), error) {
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
