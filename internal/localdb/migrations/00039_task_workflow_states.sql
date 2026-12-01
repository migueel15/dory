-- +goose NO TRANSACTION
-- +goose Up
-- Add 'validating' to task.stage (explicit handoff independent of PR draft/open)
-- and add thread.kind ('implement' | 'plan') to distinguish planning from coding.
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
CREATE TABLE tasks_new (
  id text PRIMARY KEY,
  source text NOT NULL DEFAULT 'internal',
  external_id text NOT NULL DEFAULT '',
  project_id text REFERENCES projects(id),
  repository_id text REFERENCES repositories(id),
  number integer,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  stage text NOT NULL DEFAULT 'inbox' CHECK (stage IN ('','inbox','ready','validating','done','cancelled')),
  branch text NOT NULL DEFAULT '',
  issue_number integer,
  pr_number integer,
  position text NOT NULL DEFAULT '',
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text
);
INSERT INTO tasks_new(rowid, id, source, external_id, project_id, repository_id, number, title, description, stage, branch, issue_number, pr_number, position, created_at, updated_at, archived_at)
  SELECT rowid, id, source, external_id, project_id, repository_id, number, title, description, stage, branch, issue_number, pr_number, position, created_at, updated_at, archived_at FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;
CREATE INDEX tasks_project_idx ON tasks(project_id);
CREATE INDEX tasks_issue_idx ON tasks(repository_id, issue_number);
CREATE INDEX tasks_source_number_idx ON tasks(source, repository_id, number);
CREATE INDEX tasks_source_external_idx ON tasks(source, external_id);
-- +goose StatementBegin
CREATE TRIGGER tasks_fts_insert AFTER INSERT ON tasks BEGIN
  INSERT INTO tasks_fts(rowid, title, description) VALUES (new.rowid, new.title, new.description);
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER tasks_fts_update AFTER UPDATE ON tasks BEGIN
  INSERT INTO tasks_fts(tasks_fts, rowid, title, description) VALUES ('delete', old.rowid, old.title, old.description);
  INSERT INTO tasks_fts(rowid, title, description) VALUES (new.rowid, new.title, new.description);
END;
-- +goose StatementEnd

ALTER TABLE threads ADD COLUMN kind text NOT NULL DEFAULT 'implement' CHECK (kind IN ('implement','plan'));
UPDATE threads SET kind = 'plan' WHERE title LIKE 'Definir:%';
COMMIT;
PRAGMA foreign_keys = ON;

-- +goose Down
UPDATE tasks SET stage = 'ready' WHERE stage = 'validating';
ALTER TABLE threads DROP COLUMN kind;
