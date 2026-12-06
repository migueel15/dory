-- +goose Up
-- Two replicated documents hold the user's agent instructions: 'general' for
-- every mode and 'code' for code threads. They are user data: a fresh node
-- starts with both empty.
CREATE TABLE agent_instructions (
  id text PRIMARY KEY,
  body_md text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 0,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text
);

-- +goose Down
DROP TABLE agent_instructions;
