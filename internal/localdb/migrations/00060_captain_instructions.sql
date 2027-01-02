-- +goose Up
ALTER TABLE threads ADD COLUMN captain_instructions text NOT NULL DEFAULT '';
ALTER TABLE threads ADD COLUMN captain_crew_instructions text NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE threads DROP COLUMN captain_crew_instructions;
ALTER TABLE threads DROP COLUMN captain_instructions;
