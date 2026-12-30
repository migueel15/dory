-- +goose Up
-- Replicated: the automation rules of the mesh (ADR-070).
CREATE TABLE automations (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  thread_id text NOT NULL DEFAULT '',
  node_id text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  status_reason text NOT NULL DEFAULT '',
  trigger text NOT NULL DEFAULT '{}' CHECK (json_type(trigger) = 'object'),
  actions text NOT NULL DEFAULT '[]' CHECK (json_type(actions) = 'array'),
  limits text NOT NULL DEFAULT '{}' CHECK (json_type(limits) = 'object'),
  created_by text NOT NULL DEFAULT 'user',
  created_in text NOT NULL DEFAULT '',
  runs integer NOT NULL DEFAULT 0,
  last_run_at text,
  activated_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  archived_at text
);

-- Local to the evaluating node: the facts each rule already saw and its runs.
CREATE TABLE automation_events (
  automation_id text NOT NULL,
  event_key text NOT NULL,
  run_id text NOT NULL,
  created_at text NOT NULL,
  PRIMARY KEY (automation_id, event_key)
);

CREATE TABLE automation_runs (
  id text PRIMARY KEY,
  automation_id text NOT NULL,
  event_key text NOT NULL,
  status text NOT NULL,
  reason text NOT NULL DEFAULT '',
  events text NOT NULL DEFAULT '[]',
  test integer NOT NULL DEFAULT 0,
  action_index integer NOT NULL DEFAULT 0,
  -- action whose destination node_id and thread_id belong to
  target_action integer NOT NULL DEFAULT -1,
  thread_id text NOT NULL DEFAULT '',
  node_id text NOT NULL DEFAULT '',
  counted_at text,
  finish integer NOT NULL DEFAULT 0,
  due_at text NOT NULL,
  created_at text NOT NULL,
  finished_at text,
  UNIQUE (automation_id, event_key)
);
CREATE INDEX automation_runs_pending ON automation_runs(due_at) WHERE finished_at IS NULL;

CREATE TABLE automation_schedules (
  automation_id text PRIMARY KEY,
  last_due text NOT NULL
);

CREATE TABLE signal_cursors (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at text NOT NULL
);

-- +goose Down
DROP TABLE signal_cursors;
DROP TABLE automation_schedules;
DROP TABLE automation_runs;
DROP TABLE automation_events;
DROP TABLE automations;
