package mcp

import (
	"context"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/appartifact"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

type artifactListInput struct {
	ProjectID string `json:"project_id,omitempty"`
	Scope     string `json:"scope,omitempty" jsonschema:"project, general or thread (linked to this one); empty for all"`
	Kind      string `json:"kind,omitempty"`
	Query     string `json:"query,omitempty" jsonschema:"Text of the title or body"`
	Archived  bool   `json:"archived,omitempty" jsonschema:"List the trash instead"`
	Limit     int    `json:"limit,omitempty" jsonschema:"Max artifacts to return; default 50"`
}

type artifactReadInput struct {
	ID      string `json:"id"`
	Mode    string `json:"mode,omitempty" jsonschema:"full (default), outline (headings) or section. Whiteboards: summary (default, compact element list) or full (Excalidraw JSON)"`
	Section string `json:"section,omitempty" jsonschema:"Heading to read with mode section"`
	Pages   string `json:"pages,omitempty" jsonschema:"Page or range for pdf artifacts, e.g. '12', '12-14' or '1,3,5'"`
}

type artifactCreateInput struct {
	Kind       string `json:"kind,omitempty" jsonschema:"document (default): Markdown; whiteboard: Excalidraw board (leave body empty and draw with artifact_whiteboard_apply); app: interactive React TSX app with export default"`
	Title      string `json:"title"`
	ProjectID  string `json:"project_id,omitempty" jsonschema:"Empty for a general artifact"`
	Body       string `json:"body,omitempty"`
	LinkThread *bool  `json:"link_thread,omitempty" jsonschema:"Link it to this thread; default true"`
}

type artifactWriteInput struct {
	ID       string `json:"id"`
	Body     string `json:"body" jsonschema:"The whole content"`
	Revision int64  `json:"revision" jsonschema:"Revision returned by artifact_read; the save fails if it changed since"`
	Title    string `json:"title,omitempty" jsonschema:"Optional new title; set a descriptive title if the artifact still has a default untitled name ('Sin título' or 'Documento sin título'), omit otherwise unless explicitly asked"`
}

type artifactEditInput struct {
	ID       string             `json:"id"`
	Edits    []app.ArtifactEdit `json:"edits" jsonschema:"Non-empty list of {old, new} replacements applied atomically against the current body; each old must appear once and not overlap others"`
	Revision *int64             `json:"revision,omitempty" jsonschema:"Revision returned by artifact_read; the edit fails if it changed since"`
	Title    string             `json:"title,omitempty" jsonschema:"Optional new title; set a descriptive title if the artifact still has a default untitled name ('Sin título' or 'Documento sin título'), omit otherwise unless explicitly asked"`
}

type artifactRenameInput struct {
	ID    string `json:"id"`
	Title string `json:"title" jsonschema:"New descriptive title for the artifact"`
}

type artifactIDInput struct {
	ID string `json:"id"`
}

type artifactDiffInput struct {
	ID   string `json:"id"`
	From *int64 `json:"from,omitempty" jsonschema:"Base revision to compare from (0 for empty); defaults to the revision before to"`
	To   *int64 `json:"to,omitempty" jsonschema:"Target revision to compare to; defaults to the latest revision"`
}

type whiteboardApplyInput struct {
	ID       string             `json:"id"`
	Ops      []app.WhiteboardOp `json:"ops" jsonschema:"Changes applied in order; later ops may use ids added by earlier ones"`
	Revision *int64             `json:"revision,omitempty" jsonschema:"Revision returned by artifact_read; the change fails if the board changed since"`
}

type whiteboardViewInput struct {
	ID         string   `json:"id"`
	ElementIDs []string `json:"element_ids,omitempty" jsonschema:"Elements to select and fit in view; empty fits the whole board"`
}

type artifactPDFGotoInput struct {
	ID   string `json:"id"`
	Page int    `json:"page" jsonschema:"1-based page number to navigate to"`
}

func addArtifactTools(ts *toolset, s *Deps) {
	ts.group("artifacts", toolindex.ScopeAll)
	add(ts, "artifact_list", "List Dory artifacts (documents of Dory's own, not repository files) without their body. Returns artifacts plus truncated and more when the limit cuts results.", func(ctx context.Context, in artifactListInput) (any, error) {
		f := app.ArtifactFilter{ProjectID: in.ProjectID, Scope: in.Scope, Kind: in.Kind, Query: in.Query, Archived: in.Archived}
		if in.Scope == "thread" {
			id, err := threadID(ctx, "")
			if err != nil {
				return nil, err
			}
			f.Scope, f.ThreadID = "", id
		}
		list, err := s.Artifacts.List(ctx, f)
		if err != nil {
			return nil, err
		}
		limit := in.Limit
		if limit <= 0 {
			limit = 50
		}
		return listResult("artifacts", list, limit), nil
	})
	add(ts, "artifact_read", "Read an artifact and its revision. For whiteboards it lists the elements; when it reports freehand strokes, open its image.path to see them. For long documents use mode outline, then section, to save tokens. For pdf artifacts pass pages (e.g. '12' or '12-14') to read specific pages.", func(ctx context.Context, in artifactReadInput) (any, error) {
		a, err := s.Artifacts.Get(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"id": a.ID, "kind": a.Kind, "title": a.Title, "project_id": a.ProjectID, "revision": a.Revision, "archived": a.ArchivedAt != nil}
		if a.Kind == "app" {
			if keys, err := s.Artifacts.DataList(ctx, a.ID); err == nil {
				out["data_keys"] = keys
			}
		}
		if a.Kind == "pdf" {
			if meta, err := app.ParsePDFMetadata(a.Metadata); err == nil {
				out["pages"] = meta.Pages
				if meta.FileName != "" {
					out["file_name"] = meta.FileName
				}
			}
		}
		if a.Kind == "whiteboard" && (in.Mode == "" || in.Mode == "summary") {
			board, err := app.ParseWhiteboard(a.Body)
			if err != nil {
				return nil, err
			}
			elements := board.Summary()
			out["elements"] = elements
			if bg, ok := board.AppState["viewBackgroundColor"]; ok {
				out["background"] = bg
			}
			freehand := 0
			for _, e := range elements {
				if e.Type == "freedraw" {
					freehand++
				}
			}
			if freehand > 0 {
				// Handwriting is only points: the agent has to look at the board.
				out["freehand_strokes"] = freehand
				if path, rev, _, err := s.Artifacts.WhiteboardPreview(ctx, a.ID); err == nil {
					out["image"] = map[string]any{"path": path, "revision": rev, "current": rev == a.Revision}
					out["note"] = "The board has freehand strokes (handwriting or drawings) that the element list cannot describe. Open image.path with your image/file reading tool (e.g. Read) to see them."
				} else {
					out["note"] = "The board has freehand strokes (handwriting or drawings) that the element list cannot describe, and no PNG of it exists yet: ask the user to open the board in Dory once, then call artifact_whiteboard_image."
				}
			}
			return out, nil
		}
		if strings.TrimSpace(in.Pages) != "" {
			body, err := app.Pages(a.Body, in.Pages)
			if err != nil {
				return nil, err
			}
			out["body"] = body
			return out, nil
		}
		switch in.Mode {
		case "", "full":
			out["body"] = a.Body
		case "outline":
			out["outline"] = app.Outline(a.Body)
		case "section":
			if out["body"], err = app.Section(a.Body, in.Section); err != nil {
				return nil, err
			}
		default:
			return nil, data.ErrInvalid.Msgf("mode must be full, outline or section")
		}
		return out, nil
	})
	add(ts, "artifact_create", "Create a Dory artifact, linked to this thread by default. "+appartifact.Guide, func(ctx context.Context, in artifactCreateInput) (any, error) {
		n := app.NewArtifact{Kind: in.Kind, Title: in.Title, Body: in.Body, ProjectID: &in.ProjectID, Author: "agent"}
		if in.LinkThread == nil || *in.LinkThread {
			n.ThreadID = caller(ctx)
		}
		return s.Artifacts.Create(ctx, n)
	})
	add(ts, "artifact_write", "Replace the whole content of an artifact (and optionally rename it via title). For small changes use artifact_edit. If the artifact still has a default title ('Sin título' or 'Documento sin título'), set a descriptive title; otherwise omit title unless asked.", func(ctx context.Context, in artifactWriteInput) (any, error) {
		if in.Title != "" && strings.TrimSpace(in.Title) == "" {
			return nil, data.ErrInvalid.Msgf("title is required")
		}
		a, err := s.Artifacts.Write(ctx, in.ID, in.Body, max(in.Revision, 0), "agent")
		if err != nil || in.Title == "" {
			return a, err
		}
		return s.Artifacts.Rename(ctx, in.ID, in.Title)
	})
	add(ts, "artifact_edit", "Replace one or more exact pieces of an artifact atomically in a single save (and optionally rename it via title); the user sees all changes apply at once. Each old must appear once in the current body and edits must not overlap. For full rewrites use artifact_write. If the artifact still has a default title ('Sin título' or 'Documento sin título'), set a descriptive title; otherwise omit title unless asked.", func(ctx context.Context, in artifactEditInput) (any, error) {
		if len(in.Edits) == 0 {
			return nil, data.ErrInvalid.Msgf("edits is empty")
		}
		if in.Title != "" && strings.TrimSpace(in.Title) == "" {
			return nil, data.ErrInvalid.Msgf("title is required")
		}
		base := int64(-1)
		if in.Revision != nil {
			base = *in.Revision
		}
		a, err := s.Artifacts.EditBatch(ctx, in.ID, in.Edits, base, "agent")
		if err != nil || in.Title == "" {
			return a, err
		}
		return s.Artifacts.Rename(ctx, in.ID, in.Title)
	})
	add(ts, "artifact_whiteboard_apply", "Draw on a whiteboard artifact: add, update or delete elements (shapes with labels, text, arrows between elements, frames). Read it first with artifact_read to see ids and positions. Prefer relative placement (below, right_of...) over raw coordinates; arrows follow the elements they connect. The user sees the changes live.", func(ctx context.Context, in whiteboardApplyInput) (any, error) {
		if len(in.Ops) == 0 {
			return nil, data.ErrInvalid.Msgf("ops is empty")
		}
		base := int64(-1)
		if in.Revision != nil {
			base = *in.Revision
		}
		a, ids, err := s.Artifacts.ApplyWhiteboard(ctx, in.ID, in.Ops, base, "agent")
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": a.ID, "revision": a.Revision, "touched": ids}, nil
	})
	add(ts, "artifact_whiteboard_view", "Move the user's open whiteboard to show and select some elements (or the whole board), to point at what you are talking about.", func(ctx context.Context, in whiteboardViewInput) (any, error) {
		a, err := s.Artifacts.Get(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		if a.Kind != "whiteboard" {
			return nil, data.ErrInvalid.Msgf("artifact %q is not a whiteboard", in.ID)
		}
		if thread := caller(ctx); s.Notify != nil && thread != "" {
			s.Notify("artifact_whiteboard_view", thread, map[string]any{"artifact": a.ID, "ids": in.ElementIDs})
		}
		return map[string]any{"id": a.ID, "element_ids": in.ElementIDs}, nil
	})
	add(ts, "artifact_whiteboard_image", "Look at a whiteboard as an image: returns the local path of a PNG of the whole board, which you open with your image/file reading tool (e.g. Read). Use it to read handwriting and see freehand drawings, which artifact_read only lists as freedraw strokes. No browser tab is needed. The PNG is made by the user's editor; current tells whether it shows the latest revision.", func(ctx context.Context, in artifactIDInput) (any, error) {
		path, rev, a, err := s.Artifacts.WhiteboardPreview(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": a.ID, "path": path, "image_revision": rev, "revision": a.Revision, "current": rev == a.Revision}, nil
	})
	add(ts, "artifact_rename", "Rename an artifact without changing its body. Use it to give a descriptive title to an untitled artifact ('Sin título' or 'Documento sin título'), or when the user explicitly asks to rename one.", func(ctx context.Context, in artifactRenameInput) (any, error) {
		return s.Artifacts.Rename(ctx, in.ID, in.Title)
	})
	add(ts, "artifact_history", "List the recent version history of an artifact (revision, title, author, timestamp, added/removed line counts) without bodies. Consecutive saves of one writer are coalesced into one version and old versions are pruned, so revision numbers have gaps; the current revision is always listed.", func(ctx context.Context, in artifactIDInput) (any, error) {
		return s.Artifacts.ListVersions(ctx, in.ID)
	})
	add(ts, "artifact_diff", "Get a compact unified diff between two revisions of an artifact. Defaults to the latest revision against the previous kept one. A from revision that was coalesced starts at the nearest older kept version; the result's from tells which.", func(ctx context.Context, in artifactDiffInput) (any, error) {
		fromRev, toRev := int64(-1), int64(0)
		if in.From != nil {
			fromRev = *in.From
		}
		if in.To != nil {
			toRev = *in.To
		}
		return s.Artifacts.DiffVersions(ctx, in.ID, fromRev, toRev)
	})
	add(ts, "artifact_link", "Link an artifact to this thread.", func(ctx context.Context, in artifactIDInput) (any, error) {
		thread, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		return s.Artifacts.Link(ctx, in.ID, thread)
	})
	add(ts, "artifact_unlink", "Unlink an artifact from this thread; the artifact stays.", func(ctx context.Context, in artifactIDInput) (any, error) {
		thread, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": in.ID, "thread_id": thread}, s.Artifacts.Unlink(ctx, in.ID, thread)
	})
	add(ts, "artifact_pdf_goto", "Move the user's PDF viewer to a specific 1-based page of a PDF artifact. When referencing pages of a PDF in your reply, write \"p. N\" (e.g. \"p. 12\") so the user can click it to jump the viewer to that page.", func(ctx context.Context, in artifactPDFGotoInput) (any, error) {
		if in.Page < 1 {
			return nil, data.ErrInvalid.Msgf("page must be >= 1")
		}
		a, err := s.Artifacts.Get(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		if a.Kind != "pdf" {
			return nil, data.ErrInvalid.Msgf("artifact %q is not a pdf", in.ID)
		}
		thread := caller(ctx)
		if s.Notify != nil && thread != "" {
			s.Notify("artifact_pdf_goto", thread, map[string]any{"artifact": a.ID, "page": in.Page})
		}
		return map[string]any{"id": a.ID, "page": in.Page}, nil
	})
	add(ts, "artifact_pdf_path", "Get the local filesystem path of a PDF artifact (downloading it from a peer if needed) so you can inspect it directly.", func(ctx context.Context, in artifactIDInput) (any, error) {
		path, meta, err := s.Artifacts.PDFBlobPath(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": in.ID, "path": path, "pages": meta.Pages, "file_name": meta.FileName, "size": meta.Size}, nil
	})
}
