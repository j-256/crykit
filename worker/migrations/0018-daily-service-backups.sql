-- Keep scheduler authority local to the source database and outside the restored account projection
CREATE TABLE service_backup_schedule (
  id INTEGER PRIMARY KEY CHECK(id=1),
  capture_day INTEGER NOT NULL DEFAULT -1,
  snapshot_id TEXT,
  discarding INTEGER NOT NULL DEFAULT 0 CHECK(discarding IN (0,1)),
  work_day INTEGER NOT NULL DEFAULT -1,
  steps INTEGER NOT NULL DEFAULT 0 CHECK(steps>=0),
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO service_backup_schedule(id) VALUES (1);
