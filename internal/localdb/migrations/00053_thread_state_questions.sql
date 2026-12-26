-- +goose Up
ALTER TABLE thread_state ADD COLUMN pending_questions integer NOT NULL DEFAULT 0;

UPDATE thread_state SET pending_questions = (
  SELECT COUNT(*) FROM thread_questions q
  WHERE q.thread_id = thread_state.thread_id AND q.state IN ('open', 'failed')
);

-- +goose Down
ALTER TABLE thread_state DROP COLUMN pending_questions;
