-- 003: remembers which old (Firestore) id became which new id. Lets a migration be re-run safely
-- and lets support trace any record back to where it came from.
CREATE TABLE migration_map (
  source_kind varchar(60) NOT NULL,
  source_id varchar(300) NOT NULL,
  target_id uuid NOT NULL,
  migrated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_kind, source_id)
);
CREATE INDEX migration_map_target_idx ON migration_map (target_id);
