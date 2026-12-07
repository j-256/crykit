-- Previous accounts and snapshots keep their authority regardless of their stored individual quota
ALTER TABLE accounts ADD COLUMN storage_tier TEXT NOT NULL DEFAULT 'established' CHECK(storage_tier IN ('starter','standard','established'));
-- Only an accepted changed head establishes the server-side baseline for recurring use
ALTER TABLE accounts ADD COLUMN first_published_at INTEGER CHECK(first_published_at IS NULL OR (typeof(first_published_at)='integer' AND first_published_at BETWEEN 0 AND 9007199254740991));
ALTER TABLE accounts ADD COLUMN recovery_bytes INTEGER GENERATED ALWAYS AS (length(CAST(json_array(id,normalized_email,delivery_email,username,verified_at,access,revision,capacity_bytes,created_at,session_epoch,username_withheld,storage_tier,first_published_at) AS BLOB))) VIRTUAL;
ALTER TABLE quota_counters ADD COLUMN accounted_bytes INTEGER GENERATED ALWAYS AS (payload_bytes+reserved_metadata+metadata_bytes) VIRTUAL;

-- The added JSON fields have a fixed width for every legacy row, including commas and quotes
-- Keep the conservative largest-row bound and account for the fields once in the shared ledger
-- D1 applies the migration atomically, including this one accounting adjustment on closed restore targets
DROP TRIGGER recovery_freeze_quota_counters_update;
UPDATE quota_counters SET metadata_bytes=metadata_bytes+(SELECT rows*length(',"established",null') FROM recovery_source_stats WHERE name='accounts') WHERE scope='global';
CREATE TRIGGER recovery_freeze_quota_counters_update BEFORE UPDATE ON quota_counters WHEN (SELECT state FROM recovery_control WHERE id=1) IN ('closed','verified') BEGIN SELECT RAISE(ABORT,'service_closed'); END;
UPDATE recovery_source_stats SET bytes=bytes+rows*length(',"established",null'),max_row_bytes=max_row_bytes+CASE WHEN rows>0 THEN length(',"established",null') ELSE 0 END WHERE name='accounts';
DROP TRIGGER recovery_accounts_insert;
DROP TRIGGER recovery_accounts_update;
DROP TRIGGER recovery_accounts_delete;
DROP TRIGGER recovery_charge_accounts_insert;
DROP TRIGGER recovery_charge_accounts_update;
DROP TRIGGER recovery_charge_accounts_delete;
CREATE TRIGGER recovery_accounts_insert AFTER INSERT ON accounts BEGIN
  UPDATE recovery_source_stats SET rows=rows+1,bytes=bytes+NEW.recovery_bytes,max_row_bytes=MAX(max_row_bytes,NEW.recovery_bytes) WHERE name='accounts';
  UPDATE quota_counters SET metadata_bytes=metadata_bytes+NEW.recovery_bytes,metadata_rows=metadata_rows+1 WHERE scope='global';
END;
CREATE TRIGGER recovery_accounts_update AFTER UPDATE ON accounts BEGIN
  UPDATE recovery_source_stats SET bytes=bytes+NEW.recovery_bytes-OLD.recovery_bytes,max_row_bytes=MAX(max_row_bytes,NEW.recovery_bytes) WHERE name='accounts';
  UPDATE quota_counters SET metadata_bytes=metadata_bytes+NEW.recovery_bytes-OLD.recovery_bytes WHERE scope='global';
END;
CREATE TRIGGER recovery_accounts_delete AFTER DELETE ON accounts BEGIN
  UPDATE recovery_source_stats SET rows=rows-1,bytes=bytes-OLD.recovery_bytes WHERE name='accounts';
  UPDATE quota_counters SET metadata_bytes=metadata_bytes-OLD.recovery_bytes,metadata_rows=metadata_rows-1 WHERE scope='global';
END;

-- Restore reconstructs this total from installed ownership and charges, never from snapshot counters
CREATE TABLE starter_storage_usage (id INTEGER PRIMARY KEY CHECK(id=1),used_bytes INTEGER NOT NULL CHECK(used_bytes>=0));
INSERT INTO starter_storage_usage(id,used_bytes) VALUES(1,0);
-- Admission and capacity monitoring use the same percentages against the effective project ceiling
CREATE VIEW starter_storage_policy AS SELECT 25 starter_pool_percent,25 minimum_free_percent;
CREATE TRIGGER starter_quota_insert AFTER INSERT ON quota_counters
WHEN NEW.scope<>'global' AND NEW.accounted_bytes<>0 AND EXISTS(SELECT 1 FROM accounts WHERE id=NEW.scope AND storage_tier='starter') BEGIN
  UPDATE starter_storage_usage SET used_bytes=used_bytes+NEW.accounted_bytes WHERE id=1;
END;
CREATE TRIGGER starter_quota_update AFTER UPDATE OF payload_bytes,reserved_metadata,metadata_bytes ON quota_counters
WHEN NEW.scope<>'global' AND NEW.accounted_bytes<>OLD.accounted_bytes AND EXISTS(SELECT 1 FROM accounts WHERE id=NEW.scope AND storage_tier='starter') BEGIN
  UPDATE starter_storage_usage SET used_bytes=used_bytes+NEW.accounted_bytes-OLD.accounted_bytes WHERE id=1;
END;
CREATE TRIGGER starter_quota_delete AFTER DELETE ON quota_counters
WHEN OLD.scope<>'global' AND OLD.accounted_bytes<>0 AND EXISTS(SELECT 1 FROM accounts WHERE id=OLD.scope AND storage_tier='starter') BEGIN
  UPDATE starter_storage_usage SET used_bytes=used_bytes-OLD.accounted_bytes WHERE id=1;
END;
CREATE TRIGGER starter_account_insert AFTER INSERT ON accounts WHEN NEW.storage_tier='starter' BEGIN
  UPDATE starter_storage_usage SET used_bytes=used_bytes+(SELECT accounted_bytes FROM quota_counters WHERE scope=NEW.id) WHERE id=1 AND EXISTS(SELECT 1 FROM quota_counters WHERE scope=NEW.id);
END;
CREATE TRIGGER starter_account_delete AFTER DELETE ON accounts WHEN OLD.storage_tier='starter' BEGIN
  UPDATE starter_storage_usage SET used_bytes=used_bytes-(SELECT accounted_bytes FROM quota_counters WHERE scope=OLD.id) WHERE id=1 AND EXISTS(SELECT 1 FROM quota_counters WHERE scope=OLD.id);
END;
CREATE TRIGGER starter_account_tier AFTER UPDATE OF storage_tier ON accounts WHEN (NEW.storage_tier='starter')<>(OLD.storage_tier='starter') BEGIN
  UPDATE starter_storage_usage SET used_bytes=used_bytes+((NEW.storage_tier='starter')-(OLD.storage_tier='starter'))*(SELECT accounted_bytes FROM quota_counters WHERE scope=NEW.id) WHERE id=1 AND EXISTS(SELECT 1 FROM quota_counters WHERE scope=NEW.id);
END;

-- Both observations belong to the same D1 batch so racing writers cannot pass on shared stale headroom
-- A NULL account baseline marks pending delivery or activation, whose email and identity bytes accrue to the project
CREATE TABLE storage_allocation_checks (
  account_id TEXT PRIMARY KEY NOT NULL,
  account_bytes_before INTEGER,
  project_bytes_before INTEGER NOT NULL,
  deployment_capacity INTEGER NOT NULL,
  pending_registration INTEGER NOT NULL CHECK(pending_registration IN (0,1))
);
CREATE TRIGGER enforce_storage_allocation BEFORE DELETE ON storage_allocation_checks BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM (
      SELECT COALESCE(a.storage_tier,'starter') storage_tier,COALESCE(a.capacity_bytes,0) capacity_bytes,COALESCE(q.accounted_bytes,0) account_bytes,
        g.accounted_bytes project_bytes,t.used_bytes starter_bytes,
        MIN(OLD.deployment_capacity,COALESCE(s.project_capacity_bytes,OLD.deployment_capacity)) project_capacity
      FROM service_settings s LEFT JOIN accounts a ON a.id=OLD.account_id
      LEFT JOIN quota_counters q ON q.scope=a.id
      JOIN quota_counters g ON g.scope='global'
      JOIN starter_storage_usage t ON t.id=1
      WHERE s.id='service' AND (a.id IS NOT NULL OR OLD.pending_registration=1)
    ) CROSS JOIN starter_storage_policy WHERE
      -- Existing owners may release space or rotate equal-size controls after a hard ceiling falls below retained bytes
      (account_bytes<=OLD.account_bytes_before AND project_bytes<=OLD.project_bytes_before) OR
      (account_bytes<=capacity_bytes AND project_bytes<=project_capacity AND (
        storage_tier='established' OR
        ((storage_tier='standard' OR starter_bytes<=project_capacity*starter_pool_percent/100) AND project_bytes<=project_capacity*(100-minimum_free_percent)/100)
      ))
  ) THEN RAISE(ABORT,'storage_quota_exceeded') END;
END;
