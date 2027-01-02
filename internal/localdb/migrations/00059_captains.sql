-- +goose Up
ALTER TABLE threads ADD COLUMN captain_promoted_at text;
ALTER TABLE threads ADD COLUMN captain_status text NOT NULL DEFAULT '';
ALTER TABLE threads ADD COLUMN captain_id text;
ALTER TABLE thread_runtime ADD COLUMN captain_brief_at text NOT NULL DEFAULT '';
ALTER TABLE thread_runtime ADD COLUMN captain_pending_notices text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE thread_runtime DROP COLUMN captain_pending_notices;
ALTER TABLE thread_runtime DROP COLUMN captain_brief_at;
ALTER TABLE threads DROP COLUMN captain_id;
ALTER TABLE threads DROP COLUMN captain_status;
ALTER TABLE threads DROP COLUMN captain_promoted_at;
