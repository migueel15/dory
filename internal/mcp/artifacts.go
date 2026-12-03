package mcp

import (
	"context"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
)

type artifactListInput struct {
	ProjectID string `json:"project_id,omitempty"`
	Scope     string `json:"scope,omitempty" jsonschema:"project, general or thread (linked to this one); empty for all"`
	Kind      string `json:"kind,omitempty"`
	Query     string `json:"query,omitempty" jsonschema:"Text of the title or body"`
	Archived  bool   `json:"archived,omitempty" jsonschema:"List the trash instead"`
}

type artifactReadInput struct {
	ID      string `json:"id"`
	Mode    string `json:"mode,omitempty" jsonschema:"full (default), outline (headings) or section"`
	Section string `json:"section,omitempty" jsonschema:"Heading to read with mode section"`
}

type artifactCreateInput struct {
	Kind       string `json:"kind,omitempty" jsonschema:"document (default): Markdown"`
	Title      string `json:"title"`
	ProjectID  string `json:"project_id,omitempty" jsonschema:"Empty for a general artifact"`
	Body       string `json:"body,omitempty"`
	LinkThread *bool  `json:"link_thread,omitempty" jsonschema:"Link it to this thread; default true"`
}

type artifactWriteInput struct {
	ID       string `json:"id"`
	Body     string `json:"body" jsonschema:"The whole content"`
	Revision int64  `json:"revision" jsonschema:"Revision returned by artifact_read; the save fails if it changed since"`
}

type artifactEditInput struct {
	ID       string `json:"id"`
	Old      string `json:"old" jsonschema:"Exact text to replace; it must appear once"`
	New      string `json:"new"`
	Revision *int64 `json:"revision,omitempty" jsonschema:"Revision returned by artifact_read; the edit fails if it changed since"`
}

type artifactIDInput struct {
	ID string `json:"id"`
}

func addArtifactTools(srv *sdkServer, s *Deps) {
	add(srv, "artifact_list", "List Dory artifacts (documents of Dory's own, not repository files) without their body.", func(ctx context.Context, in artifactListInput) (any, error) {
		f := app.ArtifactFilter{ProjectID: in.ProjectID, Scope: in.Scope, Kind: in.Kind, Query: in.Query, Archived: in.Archived}
		if in.Scope == "thread" {
			id, err := threadID(ctx, "")
			if err != nil {
				return nil, err
			}
			f.Scope, f.ThreadID = "", id
		}
		return s.Artifacts.List(ctx, f)
	})
	add(srv, "artifact_read", "Read an artifact and its revision. For long documents use mode outline, then section, to save tokens.", func(ctx context.Context, in artifactReadInput) (any, error) {
		a, err := s.Artifacts.Get(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"id": a.ID, "kind": a.Kind, "title": a.Title, "project_id": a.ProjectID, "revision": a.Revision, "archived": a.ArchivedAt != nil}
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
	add(srv, "artifact_create", "Create a Dory artifact, linked to this thread by default.", func(ctx context.Context, in artifactCreateInput) (any, error) {
		n := app.NewArtifact{Kind: in.Kind, Title: in.Title, Body: in.Body, ProjectID: &in.ProjectID, Author: "agent"}
		if in.LinkThread == nil || *in.LinkThread {
			n.ThreadID = caller(ctx)
		}
		return s.Artifacts.Create(ctx, n)
	})
	add(srv, "artifact_write", "Replace the whole content of an artifact. For small changes use artifact_edit.", func(ctx context.Context, in artifactWriteInput) (any, error) {
		return s.Artifacts.Write(ctx, in.ID, in.Body, max(in.Revision, 0), "agent")
	})
	add(srv, "artifact_edit", "Replace one exact piece of an artifact; the user sees it change in place. old must appear once.", func(ctx context.Context, in artifactEditInput) (any, error) {
		base := int64(-1)
		if in.Revision != nil {
			base = *in.Revision
		}
		return s.Artifacts.Edit(ctx, in.ID, in.Old, in.New, base, "agent")
	})
	add(srv, "artifact_link", "Link an artifact to this thread.", func(ctx context.Context, in artifactIDInput) (any, error) {
		thread, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		return s.Artifacts.Link(ctx, in.ID, thread)
	})
	add(srv, "artifact_unlink", "Unlink an artifact from this thread; the artifact stays.", func(ctx context.Context, in artifactIDInput) (any, error) {
		thread, err := threadID(ctx, "")
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": in.ID, "thread_id": thread}, s.Artifacts.Unlink(ctx, in.ID, thread)
	})
}
