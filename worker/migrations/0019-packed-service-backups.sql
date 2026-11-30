-- V1 captures retain their original format even when a scheduler opts in to V2
ALTER TABLE service_snapshots ADD COLUMN format INTEGER NOT NULL DEFAULT 1 CHECK(format IN (1,2));

CREATE INDEX service_backup_closing_objects ON service_backup_objects(id) WHERE state='closing' AND bucket='backup';
