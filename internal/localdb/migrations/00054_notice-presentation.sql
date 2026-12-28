-- +goose Up
ALTER TABLE notices ADD COLUMN presented_at text;

-- Recover confirmations forwarded before this node upgraded.
UPDATE notices SET presented_at = (
  SELECT json_extract(fields, '$.presented_at') FROM ops
  WHERE entity = 'notice' AND entity_id = notices.id
    AND json_type(fields, '$.presented_at') = 'text'
  ORDER BY hlc DESC LIMIT 1
) WHERE read_at IS NULL AND archived_at IS NULL;

-- +goose Down
ALTER TABLE notices DROP COLUMN presented_at;
