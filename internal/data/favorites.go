package data

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
)

const favoriteModelsSetting = "models.favorites"

// FavoriteModel identifies a model pinned by the user in the model selector.
type FavoriteModel struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

// FavoriteModels returns the user's favorite models in saved order.
func (s *Store) FavoriteModels(ctx context.Context) ([]FavoriteModel, error) {
	if s == nil {
		return []FavoriteModel{}, nil
	}
	st, err := s.Settings().Get(ctx, favoriteModelsSetting)
	if errors.Is(err, ErrNotFound) {
		return []FavoriteModel{}, nil
	}
	if err != nil {
		return nil, err
	}
	var items []FavoriteModel
	if err := json.Unmarshal([]byte(st.Value), &items); err != nil {
		return []FavoriteModel{}, nil
	}
	return normalizeFavoriteModels(items), nil
}

// SetFavoriteModels persists the user's favorite models, deduplicating and
// dropping invalid entries while preserving order.
func (s *Store) SetFavoriteModels(ctx context.Context, items []FavoriteModel) ([]FavoriteModel, error) {
	clean := normalizeFavoriteModels(items)
	raw, err := json.Marshal(clean)
	if err != nil {
		return nil, err
	}
	if _, err := s.Settings().Upsert(ctx, Setting{ID: favoriteModelsSetting, Value: string(raw)}); err != nil {
		return nil, err
	}
	return clean, nil
}

func normalizeFavoriteModels(items []FavoriteModel) []FavoriteModel {
	out := make([]FavoriteModel, 0, len(items))
	seen := make(map[FavoriteModel]struct{}, len(items))
	for _, item := range items {
		item.Provider = strings.TrimSpace(item.Provider)
		item.Model = strings.TrimSpace(item.Model)
		if item.Provider == "" || item.Model == "" {
			continue
		}
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		out = append(out, item)
	}
	return out
}
