-- +goose Up
CREATE TABLE project_locations (
  project_id text NOT NULL,
  node_id text NOT NULL,
  path text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text,
  PRIMARY KEY (project_id, node_id)
);
ALTER TABLE thread_runtime ADD COLUMN workspace_root text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE thread_runtime DROP COLUMN workspace_root;
DROP TABLE project_locations;
