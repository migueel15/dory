// Package files serves the file explorer, editor, search and live watcher of
// each thread's workspace on the node that owns it.
package files

// Entry is one item returned by a directory listing.
type Entry struct {
	Name    string `json:"name"`
	Path    string `json:"path"` // relative to root, forward slashes
	Kind    string `json:"kind"` // "file" | "dir" | "symlink"
	Size    int64  `json:"size"`
	Ignored bool   `json:"ignored,omitempty"` // matched by .gitignore
	Hidden  bool   `json:"hidden,omitempty"`  // starts with "." (includes .git)
}

// File is the content and metadata of a single file.
type File struct {
	Path     string `json:"path"`
	Content  string `json:"content"` // empty when Binary or TooLarge
	Version  string `json:"version"` // sha256 hex of content
	Size     int64  `json:"size"`
	Binary   bool   `json:"binary,omitempty"`
	TooLarge bool   `json:"too_large,omitempty"`
	ReadOnly bool   `json:"read_only,omitempty"` // no write permission or inside .git
}

// StatusEntry is one file reported by git status.
type StatusEntry struct {
	Path string `json:"path"`
	From string `json:"from,omitempty"` // original path for renames
	Code string `json:"code"`           // "M" | "A" | "D" | "R" | "U" | "?"
}

// StatusResult is the response of GET /fs/status.
type StatusResult struct {
	Repo    bool          `json:"repo"`
	Entries []StatusEntry `json:"entries"`
}

// Original is the baseline content of a file for diffing.
type Original struct {
	Content string `json:"content"`
	Exists  bool   `json:"exists"`
	Base    string `json:"base"`
	Binary  bool   `json:"binary,omitempty"`
	// EolWarning mirrors the git warning shown when core.autocrlf would
	// convert this file's LF endings to CRLF the next time git touches it.
	EolWarning string `json:"eol_warning,omitempty"`
}

// SearchQuery configures a workspace text search.
type SearchQuery struct {
	Query   string
	Regex   bool
	Case    bool
	Word    bool
	Include string
	Ignored bool
}

// SearchMatch is one hit inside a file.
type SearchMatch struct {
	Line int    `json:"line"` // 1-based
	Col  int    `json:"col"`  // 1-based byte/rune column
	Len  int    `json:"len"`
	Text string `json:"text"`
}

// SearchFile groups matches for a single file.
type SearchFile struct {
	Path    string        `json:"path"`
	Matches []SearchMatch `json:"matches"`
}

// SearchResult is the response of GET /fs/search.
type SearchResult struct {
	Files     []SearchFile `json:"files"`
	Truncated bool         `json:"truncated,omitempty"`
}

// Event is pushed over SSE when the workspace changes on disk.
type Event struct {
	Type string `json:"type"` // "changed" | "created" | "removed" | "status" | "overflow"
	Path string `json:"path,omitempty"`
	Dir  string `json:"dir,omitempty"` // parent directory, to invalidate its listing
}
