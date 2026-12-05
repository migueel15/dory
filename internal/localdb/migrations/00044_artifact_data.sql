-- +goose Up
CREATE TABLE artifact_data (
    artifact_id TEXT    NOT NULL,
    key         TEXT    NOT NULL,
    value       TEXT    NOT NULL DEFAULT '',
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    deleted     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (artifact_id, key)
);

CREATE INDEX idx_artifact_data_artifact ON artifact_data (artifact_id);

-- +goose Down
DROP TABLE artifact_data;
