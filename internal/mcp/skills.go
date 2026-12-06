package mcp

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/skills"
)

type skillSummary struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Description string            `json:"description,omitempty"`
	Source      string            `json:"source,omitempty"`
	Version     int64             `json:"version"`
	Enabled     bool              `json:"enabled"`
	Targets     data.SkillTargets `json:"targets"`
	Files       []string          `json:"files"`
}

type skillFileInfo struct {
	Path   string `json:"path"`
	Binary bool   `json:"binary"`
	Size   int    `json:"size"`
}

func summarizeSkill(s data.Skill) skillSummary {
	paths := make([]string, 0, len(s.Files))
	for p := range s.Files {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	return skillSummary{
		ID:          s.ID,
		Name:        s.Name,
		Description: s.Description,
		Source:      s.Source,
		Version:     s.Version,
		Enabled:     s.DisabledAt == nil,
		Targets:     s.Targets,
		Files:       paths,
	}
}

func addSkillTools(ts *toolset, s *Deps) {
	ts.group("skills", toolindex.ScopeAll)
	add(ts, "list_skills", "List the skills in Dory's catalog with their metadata, targets, enabled state and file paths.",
		func(ctx context.Context, _ struct{}) (any, error) {
			all, err := s.Store.Skills().ListAll(ctx, data.Filter{})
			if err != nil {
				return nil, err
			}
			out := make([]skillSummary, 0, len(all))
			for _, sk := range all {
				out = append(out, summarizeSkill(sk))
			}
			return out, nil
		})

	add(ts, "get_skill", "Read a skill by id or name, including SKILL.md and its file list. Pass file to read one supporting file (binary files report their size).",
		func(ctx context.Context, in struct {
			ID   string `json:"id,omitempty" jsonschema:"Skill id"`
			Name string `json:"name,omitempty" jsonschema:"Skill name (kebab-case)"`
			File string `json:"file,omitempty" jsonschema:"Optional relative path of a supporting file to read"`
		}) (any, error) {
			key := in.ID
			if key == "" {
				key = in.Name
			}
			sk, err := skills.FindByIDOrName(ctx, s.Store, key)
			if err != nil {
				return nil, err
			}
			if in.File != "" {
				clean, err := skills.ValidateFilePath(in.File)
				if err != nil {
					return nil, err
				}
				stored, ok := sk.Files[clean]
				if !ok {
					return nil, apperr.Newf(apperr.NotFound, "file %q not found in skill %q", clean, sk.Name)
				}
				raw, isBin, err := skills.DecodeFile(stored)
				if err != nil {
					return nil, err
				}
				if isBin {
					return map[string]any{
						"skill_id": sk.ID,
						"name":     sk.Name,
						"path":     clean,
						"binary":   true,
						"size":     len(raw),
					}, nil
				}
				return map[string]any{
					"skill_id": sk.ID,
					"name":     sk.Name,
					"path":     clean,
					"binary":   false,
					"size":     len(raw),
					"content":  string(raw),
				}, nil
			}
			paths := make([]string, 0, len(sk.Files))
			for p := range sk.Files {
				paths = append(paths, p)
			}
			sort.Strings(paths)
			files := make([]skillFileInfo, 0, len(paths))
			for _, p := range paths {
				raw, isBin, _ := skills.DecodeFile(sk.Files[p])
				files = append(files, skillFileInfo{Path: p, Binary: isBin, Size: len(raw)})
			}
			return map[string]any{
				"id":          sk.ID,
				"name":        sk.Name,
				"description": sk.Description,
				"body_md":     sk.BodyMD,
				"source":      sk.Source,
				"version":     sk.Version,
				"enabled":     sk.DisabledAt == nil,
				"targets":     sk.Targets,
				"files":       files,
			}, nil
		})

	add(ts, "save_skill", "Create or update a skill (SKILL.md, optional supporting files and target nodes/harnesses).",
		func(ctx context.Context, in struct {
			ID          string            `json:"id,omitempty" jsonschema:"Skill id when updating an existing skill"`
			Name        string            `json:"name" jsonschema:"Skill name in kebab-case"`
			Description string            `json:"description,omitempty" jsonschema:"Short description"`
			BodyMD      string            `json:"body_md,omitempty" jsonschema:"SKILL.md body without frontmatter"`
			Files       map[string]string `json:"files,omitempty" jsonschema:"Supporting files keyed by relative path (UTF-8 text or base64:<data>)"`
			Nodes       []string          `json:"nodes,omitempty" jsonschema:"Target node ids (empty = all nodes)"`
			Harnesses   []string          `json:"harnesses,omitempty" jsonschema:"Target harness ids (empty = all harnesses)"`
		}) (any, error) {
			sk := data.Skill{
				ID:          in.ID,
				Name:        in.Name,
				Description: in.Description,
				BodyMD:      in.BodyMD,
				Files:       in.Files,
				Targets:     data.SkillTargets{Nodes: in.Nodes, Harnesses: in.Harnesses},
			}
			out, err := skills.Save(ctx, s.Store, sk)
			if err != nil {
				return nil, err
			}
			return summarizeSkill(out), nil
		})

	add(ts, "skill_write_file", "Add or update a supporting file in a skill. Provide content (UTF-8 text), base64 (encoded bytes) or source_path (file on disk).",
		func(ctx context.Context, in struct {
			Skill      string `json:"skill" jsonschema:"Skill id or name"`
			Path       string `json:"path" jsonschema:"Relative file path inside the skill folder (e.g. scripts/check.sh)"`
			Content    string `json:"content,omitempty" jsonschema:"UTF-8 text content"`
			Base64     string `json:"base64,omitempty" jsonschema:"Base64-encoded binary content"`
			SourcePath string `json:"source_path,omitempty" jsonschema:"Local file path on disk to read bytes from"`
		}) (any, error) {
			sk, err := skills.FindByIDOrName(ctx, s.Store, in.Skill)
			if err != nil {
				return nil, err
			}
			var raw []byte
			switch {
			case in.SourcePath != "":
				p := in.SourcePath
				if strings.HasPrefix(p, "~/") {
					if home, err := os.UserHomeDir(); err == nil {
						p = filepath.Join(home, p[2:])
					}
				}
				raw, err = os.ReadFile(p)
				if err != nil {
					return nil, apperr.Newf(apperr.NotFound, "read source_path %q: %v", in.SourcePath, err)
				}
			case in.Base64 != "":
				raw, err = base64.StdEncoding.DecodeString(strings.TrimPrefix(in.Base64, skills.BinaryPrefix))
				if err != nil {
					return nil, apperr.Newf(apperr.Invalid, "invalid base64: %v", err)
				}
			default:
				raw = []byte(in.Content)
			}
			out, err := skills.WriteFile(ctx, s.Store, sk.ID, in.Path, raw)
			if err != nil {
				return nil, err
			}
			return summarizeSkill(out), nil
		})

	add(ts, "skill_delete_file", "Delete a supporting file from a skill.",
		func(ctx context.Context, in struct {
			Skill string `json:"skill" jsonschema:"Skill id or name"`
			Path  string `json:"path" jsonschema:"Relative file path to remove"`
		}) (any, error) {
			sk, err := skills.FindByIDOrName(ctx, s.Store, in.Skill)
			if err != nil {
				return nil, err
			}
			out, err := skills.DeleteFile(ctx, s.Store, sk.ID, in.Path)
			if err != nil {
				return nil, err
			}
			return summarizeSkill(out), nil
		})

	add(ts, "import_skill", "Import a local skill folder (SKILL.md and all supporting files) into Dory's catalog.",
		func(ctx context.Context, in struct {
			Path      string   `json:"path" jsonschema:"Path to the local skill directory"`
			Name      string   `json:"name,omitempty" jsonschema:"Optional override for the skill name (kebab-case)"`
			Overwrite bool     `json:"overwrite,omitempty" jsonschema:"Update the existing skill if one with the same name already exists"`
			Nodes     []string `json:"nodes,omitempty" jsonschema:"Target node ids (empty = all nodes)"`
			Harnesses []string `json:"harnesses,omitempty" jsonschema:"Target harness ids (empty = all harnesses)"`
		}) (any, error) {
			out, err := skills.ImportDir(ctx, s.Store, in.Path, skills.ImportOptions{
				Name:      in.Name,
				Overwrite: in.Overwrite,
				Targets:   data.SkillTargets{Nodes: in.Nodes, Harnesses: in.Harnesses},
			})
			if err != nil {
				return nil, err
			}
			return summarizeSkill(out), nil
		})

	add(ts, "set_skill_enabled", "Enable or disable a skill across all nodes.",
		func(ctx context.Context, in struct {
			Skill   string `json:"skill" jsonschema:"Skill id or name"`
			Enabled bool   `json:"enabled" jsonschema:"true to enable, false to disable"`
		}) (any, error) {
			sk, err := skills.FindByIDOrName(ctx, s.Store, in.Skill)
			if err != nil {
				return nil, err
			}
			out, err := skills.SetEnabled(ctx, s.Store, sk.ID, in.Enabled)
			if err != nil {
				return nil, err
			}
			return summarizeSkill(out), nil
		})

	add(ts, "delete_skill", "Archive a user skill, uninstalling it from all nodes.",
		func(ctx context.Context, in struct {
			Skill string `json:"skill" jsonschema:"Skill id or name"`
		}) (any, error) {
			sk, err := skills.FindByIDOrName(ctx, s.Store, in.Skill)
			if err != nil {
				return nil, err
			}
			if sk.Source == "system" {
				return nil, apperr.New(apperr.Invalid, "system skills cannot be archived; turn it off").With("reason", "system_skill_archive")
			}
			if err := s.Store.Skills().Archive(ctx, sk.ID); err != nil {
				return nil, err
			}
			return map[string]any{"id": sk.ID, "name": sk.Name, "archived": true}, nil
		})
}
