-- +goose Up
ALTER TABLE threads ADD COLUMN captain_instructions text NOT NULL DEFAULT '';
ALTER TABLE threads ADD COLUMN captain_crew_instructions text NOT NULL DEFAULT '';

-- Recover captain instructions forwarded in ops before this node upgraded.
UPDATE threads SET captain_instructions = COALESCE((
  SELECT json_extract(fields, '$.captain_instructions') FROM ops
  WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_instructions') = 'text'
  ORDER BY hlc DESC, node_id DESC, seq DESC LIMIT 1
), '') WHERE EXISTS (
  SELECT 1 FROM ops WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_instructions') = 'text'
);

UPDATE threads SET captain_crew_instructions = COALESCE((
  SELECT json_extract(fields, '$.captain_crew_instructions') FROM ops
  WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_crew_instructions') = 'text'
  ORDER BY hlc DESC, node_id DESC, seq DESC LIMIT 1
), '') WHERE EXISTS (
  SELECT 1 FROM ops WHERE entity = 'thread' AND entity_id = threads.id
    AND json_type(fields, '$.captain_crew_instructions') = 'text'
);

-- +goose Down
ALTER TABLE threads DROP COLUMN captain_crew_instructions;
ALTER TABLE threads DROP COLUMN captain_instructions;
