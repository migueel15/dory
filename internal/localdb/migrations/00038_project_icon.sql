-- +goose Up
-- Empty means the default look: a folder without color.
ALTER TABLE projects ADD COLUMN icon text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN color text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE projects DROP COLUMN color;
ALTER TABLE projects DROP COLUMN icon;
