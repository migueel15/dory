-- +goose Up
-- Version bodies are stored deflated in body_z; body keeps only the rows
-- written before this column existed until maintenance compresses them.
ALTER TABLE artifact_versions ADD COLUMN body_z blob;

-- +goose Down
ALTER TABLE artifact_versions DROP COLUMN body_z;
