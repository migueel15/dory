// Package agentinstructions keeps the user's agent instructions as two
// replicated documents, "general" for every mode and "code" for code threads,
// and installs them as managed files in the folders of each harness.
//
// The documents are user data: a new node starts with both empty and no
// content is shipped in the binary.
package agentinstructions

import (
	"context"
	"errors"

	"github.com/migueel15/dory/internal/data"
)

// Document names.
const (
	General = "general"
	Code    = "code"
)

// Doc is one instruction document with its optimistic version.
type Doc struct {
	BodyMD    string `json:"body_md"`
	Version   int64  `json:"version"`
	UpdatedAt string `json:"updated_at"`
}

// Docs is what the interface and the agents read and edit.
type Docs struct {
	General Doc `json:"general"`
	Code    Doc `json:"code"`
}

// Store reads and writes the instruction documents through the replicated
// data store, so every change reaches the other nodes through the oplog.
type Store struct{ Data *data.Store }

// New returns a store over the replicated data store.
func New(d *data.Store) *Store { return &Store{Data: d} }

// Valid reports whether name is a document Dory knows.
func Valid(name string) bool { return name == General || name == Code }

// Get returns both documents. A document that was never saved reads as empty
// with version zero, which is what Save expects to create it.
func (s *Store) Get(ctx context.Context) (Docs, error) {
	var out Docs
	for _, dst := range []struct {
		name string
		doc  *Doc
	}{{General, &out.General}, {Code, &out.Code}} {
		row, err := s.Data.AgentInstructions().Get(ctx, dst.name)
		if errors.Is(err, data.ErrNotFound) {
			continue
		}
		if err != nil {
			return Docs{}, err
		}
		*dst.doc = Doc{BodyMD: row.BodyMD, Version: row.Version, UpdatedAt: row.UpdatedAt}
	}
	return out, nil
}

// Save stores bodyMD in doc when version is still the current one. A stale
// version is a revision conflict, which the API answers with 409.
func (s *Store) Save(ctx context.Context, doc, bodyMD string, version int64) (Doc, error) {
	if !Valid(doc) {
		return Doc{}, data.ErrInvalid.Msgf("the document must be general or code")
	}
	current, err := s.Data.AgentInstructions().Get(ctx, doc)
	if errors.Is(err, data.ErrNotFound) {
		if version != 0 {
			return Doc{}, stale(doc)
		}
		row, err := s.Data.AgentInstructions().Create(ctx, data.AgentInstruction{ID: doc, BodyMD: bodyMD, Version: 1})
		if err != nil {
			return Doc{}, err
		}
		return fromRow(row), nil
	}
	if err != nil {
		return Doc{}, err
	}
	if version != current.Version {
		return Doc{}, stale(doc)
	}
	row, err := s.Data.AgentInstructions().PatchIf(ctx, doc, current.UpdatedAt, data.Fields{
		"body_md": bodyMD,
		"version": current.Version + 1,
	})
	if err != nil {
		return Doc{}, err
	}
	return fromRow(row), nil
}

// General returns the general instructions, or "" when there are none. It is
// the hook the runtime reads on every chat turn.
func (s *Store) General(ctx context.Context) string {
	docs, err := s.Get(ctx)
	if err != nil {
		return ""
	}
	return docs.General.BodyMD
}

func fromRow(row data.AgentInstruction) Doc {
	return Doc{BodyMD: row.BodyMD, Version: row.Version, UpdatedAt: row.UpdatedAt}
}

func stale(doc string) error {
	return data.ErrRevisionConflict.Msgf("the %s instructions changed since they were read", doc)
}
