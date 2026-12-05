package app

import (
	"context"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

const (
	MaxArtifactDataKey   = 256
	MaxArtifactDataValue = 64 << 10 // 64 KB per value
	MaxArtifactDataTotal = 5 << 20  // 5 MB per artifact
)

func validateDataKey(key string) error {
	if key == "" || len(key) > MaxArtifactDataKey {
		return data.ErrInvalid.Msgf("key must be 1 to %d bytes", MaxArtifactDataKey)
	}
	if strings.Contains(key, "/") {
		return data.ErrInvalid.Msgf("key cannot contain '/'")
	}
	return nil
}

// DataList returns the sorted non-deleted keys stored for an artifact.
func (s *Artifacts) DataList(ctx context.Context, artifactID string) ([]string, error) {
	if _, err := s.Get(ctx, artifactID); err != nil {
		return nil, err
	}
	rows, err := s.Store.ArtifactData().ListAll(ctx, data.Filter{Fields: map[string]any{"artifact_id": artifactID}, IncludeArchived: true})
	if err != nil {
		return nil, err
	}
	keys := []string{}
	for _, r := range rows {
		if r.Deleted == 0 {
			keys = append(keys, r.Key)
		}
	}
	slices.Sort(keys)
	return keys, nil
}

// DataGet returns the stored value for key, or nil if missing or deleted.
func (s *Artifacts) DataGet(ctx context.Context, artifactID, key string) (*string, error) {
	if err := validateDataKey(key); err != nil {
		return nil, err
	}
	if _, err := s.Get(ctx, artifactID); err != nil {
		return nil, err
	}
	rows, err := s.Store.ArtifactData().ListAll(ctx, data.Filter{Fields: map[string]any{"artifact_id": artifactID, "key": key}, IncludeArchived: true})
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 || rows[0].Deleted != 0 {
		return nil, nil
	}
	v := rows[0].Value
	return &v, nil
}

// DataSet writes a key-value entry for an active artifact, enforcing per-value
// (64 KB) and per-artifact (5 MB) size limits.
func (s *Artifacts) DataSet(ctx context.Context, artifactID, key, value string) error {
	if err := validateDataKey(key); err != nil {
		return err
	}
	if len(value) > MaxArtifactDataValue {
		return apperr.Newf(apperr.PayloadTooLarge, "value is %d bytes; the limit is %d", len(value), MaxArtifactDataValue)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.active(ctx, artifactID); err != nil {
		return err
	}
	rows, err := s.Store.ArtifactData().ListAll(ctx, data.Filter{Fields: map[string]any{"artifact_id": artifactID}, IncludeArchived: true})
	if err != nil {
		return err
	}
	total := len(key) + len(value)
	for _, r := range rows {
		if r.Deleted != 0 || r.Key == key {
			continue
		}
		total += len(r.Key) + len(r.Value)
	}
	if total > MaxArtifactDataTotal {
		return apperr.Newf(apperr.PayloadTooLarge, "artifact data would be %d bytes; the limit is %d", total, MaxArtifactDataTotal)
	}
	_, err = s.Store.ArtifactData().Upsert(ctx, data.ArtifactData{
		ArtifactID: artifactID,
		Key:        key,
		Value:      value,
		Deleted:    0,
	})
	return err
}

// DataDelete tombstones a key for an active artifact.
func (s *Artifacts) DataDelete(ctx context.Context, artifactID, key string) error {
	if err := validateDataKey(key); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.active(ctx, artifactID); err != nil {
		return err
	}
	_, err := s.Store.ArtifactData().Upsert(ctx, data.ArtifactData{
		ArtifactID: artifactID,
		Key:        key,
		Value:      "",
		Deleted:    1,
	})
	return err
}
