-- +goose Up
ALTER TABLE automation_runs ADD COLUMN action_version text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE automation_runs DROP COLUMN action_version;
