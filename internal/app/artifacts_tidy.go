package app

import (
	"context"
	"errors"
	"log"
	"path/filepath"
	"time"
)

// Tidy frees what the artifacts of this node no longer need: history beyond
// its retention, PDF files and board previews nothing uses, and temporary
// files of interrupted writes. The content of every artifact stays.
func (s *Artifacts) Tidy(ctx context.Context) error {
	return errors.Join(
		s.TidyVersions(ctx, time.Now()),
		s.purgeImages(ctx),
		s.PurgeUnusedPDFBlobs(ctx),
		s.PurgeOrphanPreviews(ctx),
	)
}

// Purged drops the local data of an artifact deleted for good.
func (s *Artifacts) Purged(ctx context.Context, id string) {
	if err := s.Store.ArtifactVersions().DeleteAll(ctx, id); err != nil {
		log.Printf("app: drop history of purged artifact %s: %v", id, err)
	}
	s.removePreview(id)
	if err := s.purgeImages(ctx); err != nil {
		log.Printf("purge images: %v", err)
	}
	if err := s.PurgeUnusedPDFBlobs(ctx); err != nil {
		log.Printf("app: purge unused pdf blobs after artifact %s: %v", id, err)
	}
}

// LocalBytes is the space the artifacts take on this node besides their rows.
func (s *Artifacts) LocalBytes(ctx context.Context) (int64, error) {
	n, err := s.Store.ArtifactVersions().Bytes(ctx)
	if err != nil || s.DataDir == "" {
		return n, err
	}
	return n + dirSize(filepath.Join(s.DataDir, "blobs")) + dirSize(filepath.Join(s.DataDir, "whiteboard-previews")), nil
}
