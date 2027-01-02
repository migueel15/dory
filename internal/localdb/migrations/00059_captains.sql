-- +goose Up
ALTER TABLE threads ADD COLUMN captain_promoted_at text;
ALTER TABLE threads ADD COLUMN captain_status text NOT NULL DEFAULT '';
ALTER TABLE threads ADD COLUMN captain_id text;
ALTER TABLE thread_runtime ADD COLUMN captain_brief_at text NOT NULL DEFAULT '';
ALTER TABLE thread_runtime ADD COLUMN captain_pending_notices text NOT NULL DEFAULT '';

-- Recover captain fields forwarded in ops before this node upgraded.
UPDATE threads SET captain_promoted_at = (
  SELECT json_extract(fields, '$.captain_promoted_at') FROM ops
  WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_promoted_at') IS NOT NULL
  ORDER BY hlc DESC, node_id DESC, seq DESC LIMIT 1
) WHERE EXISTS (
  SELECT 1 FROM ops WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_promoted_at') IS NOT NULL
);

UPDATE threads SET captain_status = COALESCE((
  SELECT json_extract(fields, '$.captain_status') FROM ops
  WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_status') = 'text'
  ORDER BY hlc DESC, node_id DESC, seq DESC LIMIT 1
), '') WHERE EXISTS (
  SELECT 1 FROM ops WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_status') = 'text'
);

UPDATE threads SET captain_id = (
  SELECT json_extract(fields, '$.captain_id') FROM ops
  WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_id') IS NOT NULL
  ORDER BY hlc DESC, node_id DESC, seq DESC LIMIT 1
) WHERE EXISTS (
  SELECT 1 FROM ops WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_id') IS NOT NULL
);

-- +goose Down
ALTER TABLE thread_runtime DROP COLUMN captain_pending_notices;
ALTER TABLE thread_runtime DROP COLUMN captain_brief_at;
ALTER TABLE threads DROP COLUMN captain_id;
ALTER TABLE threads DROP COLUMN captain_status;
ALTER TABLE threads DROP COLUMN captain_promoted_at;
