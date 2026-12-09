-- Operational progress only; restarting a pass after restore is safe because eligibility is checked again
CREATE TABLE generation_cleanup_cursor (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  sweep_until INTEGER,
  expires_at INTEGER,
  generation_id TEXT,
  CHECK ((sweep_until IS NULL AND expires_at IS NULL AND generation_id IS NULL)
      OR (sweep_until IS NOT NULL AND expires_at IS NOT NULL AND generation_id IS NOT NULL AND expires_at<=sweep_until))
);
INSERT INTO generation_cleanup_cursor(singleton) VALUES (1);

-- The expiry order crosses both live states and keeps ties stable across bounded pages
CREATE INDEX generations_due_by_expiry ON storage_generations(expires_at,id) WHERE state IN ('staging','ready');

-- Start each recovery pin check from the candidate generation
CREATE INDEX recovery_generation_pin ON recovery_revisions(generation,account_id,operation_id) WHERE generation IS NOT NULL;
