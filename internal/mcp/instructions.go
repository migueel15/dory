package mcp

import (
	"context"
	"strings"

	"github.com/migueel15/dory/internal/agentinstructions"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/mcp/toolindex"
)

func addInstructionTools(ts *toolset, s *Deps) {
	ts.group("skills", toolindex.ScopeAll)
	add(ts, "instructions_read", "Read the user's agent instructions: general (every mode) and code (code threads). Pass doc to read only general or code.",
		func(ctx context.Context, in struct {
			Doc string `json:"doc,omitempty" jsonschema:"Optional document: general or code"`
		}) (any, error) {
			if s.Instructions == nil {
				return nil, apperr.New(apperr.Unavailable, "agent instructions are not available").With("reason", "no_instructions")
			}
			docs, err := s.Instructions.Get(ctx)
			if err != nil {
				return nil, err
			}
			switch in.Doc {
			case "":
				return docs, nil
			case agentinstructions.General:
				return docs.General, nil
			case agentinstructions.Code:
				return docs.Code, nil
			}
			return nil, apperr.Newf(apperr.Invalid, "the document must be general or code")
		})

	add(ts, "instructions_write", "Replace one of the user's agent instruction documents. doc is general (every mode) or code (code threads).",
		func(ctx context.Context, in struct {
			Doc    string `json:"doc" jsonschema:"Document to replace: general or code"`
			BodyMD string `json:"body_md" jsonschema:"Full markdown body"`
		}) (any, error) {
			if s.Instructions == nil {
				return nil, apperr.New(apperr.Unavailable, "agent instructions are not available").With("reason", "no_instructions")
			}
			docs, err := s.Instructions.Get(ctx)
			if err != nil {
				return nil, err
			}
			version := docs.General.Version
			if in.Doc == agentinstructions.Code {
				version = docs.Code.Version
			}
			return s.Instructions.Save(ctx, in.Doc, in.BodyMD, version)
		})

	add(ts, "instructions_edit", "Edit one of the user's agent instruction documents with ordered {old,new} replacements. All of them are applied to a copy and saved at once, or none is.",
		func(ctx context.Context, in struct {
			Doc          string `json:"doc" jsonschema:"Document to edit: general or code"`
			Replacements []struct {
				Old string `json:"old" jsonschema:"Exact text to find"`
				New string `json:"new" jsonschema:"Replacement text"`
			} `json:"replacements" jsonschema:"Ordered exact replacements"`
		}) (any, error) {
			if s.Instructions == nil {
				return nil, apperr.New(apperr.Unavailable, "agent instructions are not available").With("reason", "no_instructions")
			}
			if len(in.Replacements) == 0 {
				return nil, apperr.New(apperr.Invalid, "replacements cannot be empty")
			}
			docs, err := s.Instructions.Get(ctx)
			if err != nil {
				return nil, err
			}
			var body string
			var version int64
			switch in.Doc {
			case agentinstructions.General:
				body, version = docs.General.BodyMD, docs.General.Version
			case agentinstructions.Code:
				body, version = docs.Code.BodyMD, docs.Code.Version
			default:
				return nil, apperr.Newf(apperr.Invalid, "the document must be general or code")
			}
			next := body
			for _, r := range in.Replacements {
				if r.Old == "" {
					return nil, apperr.New(apperr.Invalid, "the old text cannot be empty")
				}
				if !strings.Contains(next, r.Old) {
					return nil, apperr.Newf(apperr.Invalid, "the text %q is not in the %s instructions", r.Old, in.Doc)
				}
				next = strings.Replace(next, r.Old, r.New, 1)
			}
			return s.Instructions.Save(ctx, in.Doc, next, version)
		})
}
