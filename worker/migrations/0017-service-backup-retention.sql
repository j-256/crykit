-- Persist the retry delay so an unsafe fence cannot stall other due backups across invocations
ALTER TABLE service_snapshots ADD COLUMN expiry_retry_at INTEGER NOT NULL DEFAULT 0;
-- The maintenance tick finds due backups without scanning permanent expired records
CREATE INDEX service_snapshots_retention ON service_snapshots(created_at) WHERE state <> 'expired';
