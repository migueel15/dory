-- +goose Up
-- A side chat is a conversation opened next to another thread. It is not a
-- subagent (parent_id) nor a thread the agent created (origin_id).
ALTER TABLE threads ADD COLUMN side_of text;
-- Local to the owner: the history of the host fixed when the side chat was
-- created. It opens every new harness session of the side chat.
ALTER TABLE thread_runtime ADD COLUMN side_context text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE thread_runtime DROP COLUMN side_context;
ALTER TABLE threads DROP COLUMN side_of;
