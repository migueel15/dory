-- +goose Up
-- Local history follows the materialized document, including remote writes.
CREATE TABLE plan_revisions (
  plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  author text NOT NULL,
  saved_at text NOT NULL,
  body_md text NOT NULL,
  PRIMARY KEY (plan_id, revision)
);

-- Recover only revisions whose text survived log compaction. A patch omits
-- unchanged fields, so the author may be unknown at the compaction boundary.
WITH writes AS (
  SELECT o.entity_id AS plan_id, o.hlc, o.fields,
         json_extract(o.fields, '$.revision') AS rev,
         json_extract(o.fields, '$.author') AS author
  FROM ops o JOIN plans p ON p.id = o.entity_id
  WHERE o.entity = 'plan' AND json_extract(o.fields, '$.revision') BETWEEN 1 AND (p.revision - 1)
), ranked AS (
  SELECT *, dense_rank() OVER (PARTITION BY plan_id ORDER BY rev DESC) AS recent,
         count(author) OVER (PARTITION BY plan_id ORDER BY hlc) AS writer
  FROM writes
), stamped AS (
  SELECT *, max(author) OVER (PARTITION BY plan_id, writer) AS who FROM ranked
)
INSERT OR REPLACE INTO plan_revisions
SELECT plan_id, rev, coalesce(who, ''), json_extract(fields, '$.updated_at'), json_extract(fields, '$.body_md')
FROM stamped WHERE recent <= 49 AND json_type(fields, '$.body_md') = 'text'
  AND json_type(fields, '$.updated_at') = 'text' ORDER BY hlc;

INSERT OR REPLACE INTO plan_revisions
SELECT id, revision, author, updated_at, body_md FROM plans WHERE revision > 0;

-- +goose StatementBegin
CREATE TRIGGER plan_revision_insert AFTER INSERT ON plans WHEN new.revision > 0 BEGIN
  INSERT INTO plan_revisions VALUES (new.id, new.revision, new.author, new.updated_at, new.body_md);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER plan_revision_update AFTER UPDATE ON plans
WHEN new.revision > 0 AND (new.revision <> old.revision OR new.body_md <> old.body_md OR new.author <> old.author) BEGIN
  INSERT INTO plan_revisions VALUES (new.id, new.revision, new.author, new.updated_at, new.body_md)
    ON CONFLICT(plan_id, revision) DO UPDATE SET
      author = excluded.author, saved_at = excluded.saved_at, body_md = excluded.body_md;
  DELETE FROM plan_revisions WHERE plan_id = new.id AND revision NOT IN (
    SELECT revision FROM plan_revisions WHERE plan_id = new.id ORDER BY revision DESC LIMIT 50
  );
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER plan_revision_update;
DROP TRIGGER plan_revision_insert;
DROP TABLE plan_revisions;
