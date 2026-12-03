-- +goose Up
-- Replicated: artifacts are Dory's own documents. project_id is null for
-- general ones; body holds the content in the format of its kind. There are no
-- foreign keys, so ops from any node apply in any order.
CREATE TABLE artifacts (
  id text PRIMARY KEY,
  kind text NOT NULL DEFAULT 'document',
  title text NOT NULL DEFAULT '',
  project_id text,
  body text NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 0,
  author text NOT NULL DEFAULT 'user',
  metadata text NOT NULL DEFAULT '{}' CHECK (json_type(metadata) = 'object'),
  created_at text NOT NULL DEFAULT '',
  updated_at text NOT NULL DEFAULT '',
  archived_at text
);
CREATE INDEX artifacts_project_idx ON artifacts(project_id);

CREATE TABLE artifact_links (
  artifact_id text NOT NULL,
  thread_id text NOT NULL,
  created_at text NOT NULL DEFAULT '',
  archived_at text,
  PRIMARY KEY (artifact_id, thread_id)
);
CREATE INDEX artifact_links_thread_idx ON artifact_links(thread_id);

-- +goose Down
DROP TABLE artifact_links;
DROP TABLE artifacts;
