-- +goose Up
ALTER TABLE threads ADD COLUMN mode text NOT NULL DEFAULT 'code';

-- +goose Down
ALTER TABLE threads DROP COLUMN mode;
