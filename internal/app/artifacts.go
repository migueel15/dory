package app

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/appartifact"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

// MaxArtifactBody bounds a body: every save travels whole in the operation log.
const MaxArtifactBody = 1 << 20

// ErrArtifactConflict refuses a save based on an older revision.
var ErrArtifactConflict = apperr.New(apperr.RevisionConflict, "the artifact changed since it was read; read it again")

// artifactKind is what the core needs to know about one type of artifact.
type artifactKind struct {
	// normalize validates a body and gives the form that is stored.
	normalize func(string) (string, error)
}

// artifactKinds is the registry of types; adding one does not touch the core.
var artifactKinds = map[string]artifactKind{
	"document":   {normalize: func(body string) (string, error) { return strings.TrimSpace(body), nil }},
	"pdf":        {normalize: func(body string) (string, error) { return strings.TrimSpace(body), nil }},
	"whiteboard": {normalize: normalizeWhiteboard},
	"app":        {normalize: appartifact.Validate},
}

// Artifacts manages Dory's own documents and their links to threads. Its lock
// serializes the saves on this node.
type Artifacts struct {
	Store      *data.Store
	DataDir    string
	MaxPDFSize int64
	// FetchBlob asks connected peers for a PDF blob by SHA-256 when missing locally.
	FetchBlob func(ctx context.Context, sha256 string) ([]byte, error)

	mu sync.Mutex
}

// ArtifactFilter narrows a list. Scope is "" (any), "project" or "general".
type ArtifactFilter struct {
	ProjectID, Scope, ThreadID, Kind, Query string
	// Archived lists the trash instead of the active artifacts.
	Archived bool
}

// ArtifactSummary is an artifact in a list: no body, plus the threads using it.
type ArtifactSummary struct {
	ID         string          `json:"id"`
	Kind       string          `json:"kind"`
	Title      string          `json:"title"`
	ProjectID  *string         `json:"project_id"`
	Revision   int64           `json:"revision"`
	Author     string          `json:"author"`
	Metadata   json.RawMessage `json:"metadata"`
	CreatedAt  string          `json:"created_at"`
	UpdatedAt  string          `json:"updated_at"`
	ArchivedAt *string         `json:"archived_at"`
	Threads    int             `json:"threads"`
}

// List returns the matching artifacts, the latest change first.
func (s *Artifacts) List(ctx context.Context, f ArtifactFilter) ([]ArtifactSummary, error) {
	fields := map[string]any{}
	if f.Kind != "" {
		fields["kind"] = f.Kind
	}
	if f.ProjectID != "" {
		fields["project_id"] = f.ProjectID
	}
	all, err := s.Store.Artifacts().ListAll(ctx, data.Filter{Fields: fields, IncludeArchived: f.Archived})
	if err != nil {
		return nil, err
	}
	links, err := s.Store.ArtifactLinks().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	count, linked := map[string]int{}, map[string]bool{}
	for _, l := range links {
		count[l.ArtifactID]++
		linked[l.ArtifactID] = linked[l.ArtifactID] || l.ThreadID == f.ThreadID
	}
	query := strings.ToLower(strings.TrimSpace(f.Query))
	out := []ArtifactSummary{}
	for _, a := range all {
		switch {
		case f.Archived != (a.ArchivedAt != nil),
			f.Scope == "general" && a.ProjectID != nil,
			f.Scope == "project" && a.ProjectID == nil,
			f.ThreadID != "" && !linked[a.ID],
			query != "" && !strings.Contains(strings.ToLower(a.Title+"\n"+a.Body), query):
			continue
		}
		out = append(out, ArtifactSummary{a.ID, a.Kind, a.Title, a.ProjectID, a.Revision, a.Author, a.Metadata, a.CreatedAt, a.UpdatedAt, a.ArchivedAt, count[a.ID]})
	}
	slices.SortStableFunc(out, func(x, y ArtifactSummary) int { return compareTimes(y.UpdatedAt, x.UpdatedAt) })
	return out, nil
}

func compareTimes(a, b string) int {
	x, _ := time.Parse(time.RFC3339Nano, a)
	y, _ := time.Parse(time.RFC3339Nano, b)
	return x.Compare(y)
}

// Get reads an artifact, archived or not.
func (s *Artifacts) Get(ctx context.Context, id string) (data.Artifact, error) {
	found, err := s.Store.Artifacts().ListAll(ctx, data.Filter{Fields: map[string]any{"id": id}, IncludeArchived: true})
	if err != nil {
		return data.Artifact{}, err
	}
	if len(found) == 0 {
		return data.Artifact{}, data.ErrNotFound.Msgf("artifact %q", id)
	}
	return found[0], nil
}

// active reads an artifact that is not in the trash, so it can be changed.
func (s *Artifacts) active(ctx context.Context, id string) (data.Artifact, error) {
	a, err := s.Get(ctx, id)
	if err == nil && a.ArchivedAt != nil {
		err = data.ErrInvalid.Msgf("artifact %q is archived; restore it first", id)
	}
	return a, err
}

func normalizeArtifact(kind, body string) (string, error) {
	k, ok := artifactKinds[kind]
	if !ok {
		return "", data.ErrInvalid.Msgf("unknown artifact kind %q", kind)
	}
	body, err := k.normalize(body)
	if err == nil && len(body) > MaxArtifactBody {
		err = apperr.Newf(apperr.PayloadTooLarge, "the artifact body is %d bytes; the limit is %d", len(body), MaxArtifactBody)
	}
	return body, err
}

// NewArtifact is what is needed to create one. ThreadID links it at once.
type NewArtifact struct {
	Kind, Title, Body, Author, ThreadID string
	ProjectID                           *string
	Metadata                            json.RawMessage
}

func (s *Artifacts) Create(ctx context.Context, in NewArtifact) (data.Artifact, error) {
	if in.Kind == "" {
		in.Kind = "document"
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		return data.Artifact{}, data.ErrInvalid.Msgf("title is required")
	}
	body, err := normalizeArtifact(in.Kind, in.Body)
	if err != nil {
		return data.Artifact{}, err
	}
	if in.ProjectID != nil && *in.ProjectID == "" {
		in.ProjectID = nil
	}
	if in.ProjectID != nil {
		if _, err := s.Store.Projects().Get(ctx, *in.ProjectID); err != nil {
			return data.Artifact{}, err
		}
	}
	if in.ThreadID != "" {
		if _, err := s.Store.Threads().Get(ctx, in.ThreadID); err != nil {
			return data.Artifact{}, err
		}
	}
	meta := in.Metadata
	if len(meta) == 0 {
		meta = json.RawMessage(`{}`)
	}
	a, err := s.Store.Artifacts().Create(ctx, data.Artifact{Kind: in.Kind, Title: title, ProjectID: in.ProjectID,
		Body: body, Revision: 1, Author: in.Author, Metadata: meta})
	if err != nil {
		return a, err
	}
	if err := s.Store.ArtifactVersions().Record(ctx, a); err != nil {
		return a, err
	}
	if in.ThreadID == "" {
		return a, nil
	}
	_, err = s.Link(ctx, a.ID, in.ThreadID)
	return a, err
}

// Write replaces the body. With base >= 0 it refuses the save when the
// artifact is no longer at that revision.
func (s *Artifacts) Write(ctx context.Context, id, body string, base int64, author string) (data.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, err := s.active(ctx, id)
	if err != nil {
		return cur, err
	}
	return s.write(ctx, cur, body, base, author)
}

func (s *Artifacts) write(ctx context.Context, cur data.Artifact, body string, base int64, author string) (data.Artifact, error) {
	if cur.Kind == "pdf" {
		return cur, data.ErrInvalid.Msgf("pdf artifact text is read-only")
	}
	if base >= 0 && base != cur.Revision {
		return cur, ErrArtifactConflict.Msgf("now at revision %d", cur.Revision).With("revision", cur.Revision)
	}
	body, err := normalizeArtifact(cur.Kind, body)
	if err != nil || body == cur.Body {
		return cur, err
	}
	_ = s.Store.ArtifactVersions().RecordIfMissing(ctx, cur)
	out, err := s.Store.Artifacts().PatchIf(ctx, cur.ID, cur.UpdatedAt, data.Fields{"body": body, "revision": cur.Revision + 1, "author": author})
	if errors.Is(err, data.ErrRevisionConflict) {
		return cur, ErrArtifactConflict
	}
	if err == nil {
		err = s.recordVersion(ctx, out)
	}
	return out, err
}

// TextEdit describes one exact text replacement in a document body.
type TextEdit struct {
	Old string `json:"old" jsonschema:"Exact text to replace; must appear once in the document"`
	New string `json:"new" jsonschema:"Replacement text"`
}

// ArtifactEdit is an alias of TextEdit for artifact batch edits.
type ArtifactEdit = TextEdit

// applyTextEdits validates and applies all edits atomically against body.
// Every old string must appear once in the original body and no two matches may overlap.
func applyTextEdits(body string, edits []TextEdit, target string) (string, error) {
	if len(edits) == 0 {
		return "", data.ErrInvalid.Msgf("edits is empty")
	}
	type editSpan struct {
		idx         int
		start, end  int
		replacement string
	}
	spans := make([]editSpan, 0, len(edits))
	for i, e := range edits {
		if e.Old == "" {
			return "", data.ErrInvalid.Msgf("edits[%d].old is empty; write the whole %s instead", i, target)
		}
		switch n := strings.Count(body, e.Old); n {
		case 0:
			return "", data.ErrInvalid.Msgf("edits[%d].old is not in the %s; read it again", i, target)
		case 1:
		default:
			return "", data.ErrInvalid.Msgf("edits[%d].old appears %d times; include more context", i, n)
		}
		start := strings.Index(body, e.Old)
		spans = append(spans, editSpan{idx: i, start: start, end: start + len(e.Old), replacement: e.New})
	}
	slices.SortFunc(spans, func(a, b editSpan) int { return cmp.Compare(a.start, b.start) })
	for i := 1; i < len(spans); i++ {
		if spans[i-1].end > spans[i].start {
			return "", data.ErrInvalid.Msgf("edits[%d] and edits[%d] overlap; combine them into one edit", spans[i-1].idx, spans[i].idx)
		}
	}
	var b strings.Builder
	pos := 0
	for _, sp := range spans {
		b.WriteString(body[pos:sp.start])
		b.WriteString(sp.replacement)
		pos = sp.end
	}
	b.WriteString(body[pos:])
	return b.String(), nil
}

// Edit replaces one exact piece of the body, which must appear once. A
// negative base applies it to whatever is saved now.
func (s *Artifacts) Edit(ctx context.Context, id, old, replacement string, base int64, author string) (data.Artifact, error) {
	return s.EditBatch(ctx, id, []ArtifactEdit{{Old: old, New: replacement}}, base, author)
}

// EditBatch applies all replacements atomically against the current body in a
// single save, producing at most one revision increment. Every old string must
// appear once in the original body and no two matches may overlap.
func (s *Artifacts) EditBatch(ctx context.Context, id string, edits []ArtifactEdit, base int64, author string) (data.Artifact, error) {
	if len(edits) == 0 {
		return data.Artifact{}, data.ErrInvalid.Msgf("edits is empty")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, err := s.active(ctx, id)
	if err != nil {
		return cur, err
	}
	if cur.Kind == "pdf" {
		return cur, data.ErrInvalid.Msgf("pdf artifact text is read-only")
	}
	if base >= 0 && base != cur.Revision {
		return cur, ErrArtifactConflict.Msgf("now at revision %d", cur.Revision).With("revision", cur.Revision)
	}
	next, err := applyTextEdits(cur.Body, edits, "artifact")
	if err != nil {
		return cur, err
	}
	return s.write(ctx, cur, next, cur.Revision, author)
}

// Rename changes the title; the revision only counts saves of the body. It
// holds the lock so a save in flight does not fail on the changed row.
func (s *Artifacts) Rename(ctx context.Context, id, title string) (data.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, err := s.active(ctx, id)
	if err != nil {
		return cur, err
	}
	if title = strings.TrimSpace(title); title == "" {
		return cur, data.ErrInvalid.Msgf("title is required")
	}
	out, err := s.Store.Artifacts().Patch(ctx, id, data.Fields{"title": title})
	if err == nil {
		err = s.Store.ArtifactVersions().Record(ctx, out)
	}
	return out, err
}

// Archive sends an artifact to the trash; its links stay for a restore.
func (s *Artifacts) Archive(ctx context.Context, id string) error {
	if _, err := s.active(ctx, id); err != nil {
		return err
	}
	return s.Store.Artifacts().Archive(ctx, id)
}

func (s *Artifacts) Restore(ctx context.Context, id string) (data.Artifact, error) {
	cur, err := s.Get(ctx, id)
	if err != nil || cur.ArchivedAt == nil {
		return cur, err
	}
	return s.Store.Artifacts().Patch(ctx, id, data.Fields{"archived_at": nil})
}

// Link attaches an artifact to a thread; linking again changes nothing.
func (s *Artifacts) Link(ctx context.Context, id, threadID string) (data.ArtifactLink, error) {
	if _, err := s.active(ctx, id); err != nil {
		return data.ArtifactLink{}, err
	}
	if _, err := s.Store.Threads().Get(ctx, threadID); err != nil {
		return data.ArtifactLink{}, err
	}
	return s.Store.ArtifactLinks().Upsert(ctx, data.ArtifactLink{ArtifactID: id, ThreadID: threadID})
}

func (s *Artifacts) Unlink(ctx context.Context, id, threadID string) error {
	return s.Store.ArtifactLinks().Archive(ctx, id+"/"+threadID)
}

// OfThread is the active artifacts linked to a thread.
func (s *Artifacts) OfThread(ctx context.Context, threadID string) ([]ArtifactSummary, error) {
	if threadID == "" {
		return []ArtifactSummary{}, nil
	}
	rows, err := s.Store.LocalDB().QueryContext(ctx, `
		SELECT a.id, a.kind, a.title, a.project_id, a.revision, a.author,
		       json(a.metadata), a.created_at, a.updated_at,
		       (SELECT count(*) FROM artifact_links AS links
		        WHERE links.artifact_id = a.id AND links.archived_at IS NULL)
		FROM artifact_links AS l
		JOIN artifacts AS a ON a.id = l.artifact_id
		WHERE l.thread_id = ? AND l.archived_at IS NULL AND a.archived_at IS NULL
		ORDER BY a.created_at, a.id`, threadID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []ArtifactSummary{}
	for rows.Next() {
		var a ArtifactSummary
		var metadata []byte
		if err := rows.Scan(&a.ID, &a.Kind, &a.Title, &a.ProjectID, &a.Revision, &a.Author,
			&metadata, &a.CreatedAt, &a.UpdatedAt, &a.Threads); err != nil {
			return nil, err
		}
		a.Metadata = metadata
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slices.SortStableFunc(out, func(x, y ArtifactSummary) int { return compareTimes(y.UpdatedAt, x.UpdatedAt) })
	return out, nil
}

// Threads is the threads linked to an artifact, the latest activity first.
func (s *Artifacts) Threads(ctx context.Context, id string) ([]data.Thread, error) {
	links, err := s.Store.ArtifactLinks().ListAll(ctx, data.Filter{Fields: map[string]any{"artifact_id": id}})
	if err != nil {
		return nil, err
	}
	out := []data.Thread{}
	for _, l := range links {
		t, err := s.Store.Threads().Get(ctx, l.ThreadID)
		if errors.Is(err, data.ErrNotFound) {
			continue // archived threads no longer use it
		} else if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	slices.SortStableFunc(out, func(x, y data.Thread) int { return compareTimes(activity(y), activity(x)) })
	return out, nil
}

func activity(t data.Thread) string {
	if t.LastActivityAt != nil {
		return *t.LastActivityAt
	}
	return t.CreatedAt
}
