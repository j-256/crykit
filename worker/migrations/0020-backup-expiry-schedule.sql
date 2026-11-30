-- Existing reservations may predate the capture journal and are already admitted as V1
ALTER TABLE service_backup_schedule ADD COLUMN capture_format INTEGER NOT NULL DEFAULT 1 CHECK(capture_format IN (1,2));

-- Physical expiry cannot consume the capacity admitted for the same day's capture
ALTER TABLE service_backup_schedule ADD COLUMN expiry_work_day INTEGER NOT NULL DEFAULT -1;
ALTER TABLE service_backup_schedule ADD COLUMN expiry_steps INTEGER NOT NULL DEFAULT 0 CHECK(expiry_steps>=0);
