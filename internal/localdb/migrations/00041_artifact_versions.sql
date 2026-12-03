-- +goose Up
-- Local version history derived from artifact writes on this node. Not
-- replicated through the oplog, so it does not inflate mesh traffic and
-- survives oplog compaction.
CREATE TABLE artifact_versions (
  artifact_id text NOT NULL,
  revision integer NOT NULL,
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  author text NOT NULL DEFAULT 'user',
  created_at text NOT NULL DEFAULT '',
  PRIMARY KEY (artifact_id, revision)
);

-- +goose Down
DROP TABLE artifact_versions;
