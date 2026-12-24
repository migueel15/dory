-- +goose Up
-- Which external items without a Dory task the kanban shows. Empty means the
-- default: only those related to the user.
ALTER TABLE projects ADD COLUMN board_scope text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE projects DROP COLUMN board_scope;
