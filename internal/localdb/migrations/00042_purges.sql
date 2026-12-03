-- +goose Up
-- Replicated deletion marks (ADR-050).
CREATE TABLE purges (
  id text PRIMARY KEY,
  entity text NOT NULL DEFAULT '',
  target_id text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT 'manual',
  created_at text NOT NULL DEFAULT '',
  updated_at text NOT NULL DEFAULT '',
  archived_at text
);
CREATE INDEX purges_target_idx ON purges(entity, target_id);

-- Clock of the latest mark this node has already dropped.
ALTER TABLE node_state ADD COLUMN purge_horizon text NOT NULL DEFAULT '';

-- +goose StatementBegin
CREATE TRIGGER tasks_fts_delete AFTER DELETE ON tasks BEGIN
  INSERT INTO tasks_fts(tasks_fts, rowid, title, description) VALUES ('delete', old.rowid, old.title, old.description);
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER memories_fts_delete AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER memories_fts_delete;
DROP TRIGGER tasks_fts_delete;
ALTER TABLE node_state DROP COLUMN purge_horizon;
DROP TABLE purges;
