-- The auth journal keeps immutable receipts, and sessions can retain referenced credential or device proofs
-- Charge their account and project liabilities without restoring an old session or changing a sealed snapshot
-- Pending signup receipts have no verified owner; proof of an email address alone must never charge that person's account
ALTER TABLE auth_transactions ADD COLUMN auth_charge_bytes INTEGER GENERATED ALWAYS AS (length(CAST(json_array(id,account_id,attempt_id,kind,request_digest,receipt,created_at) AS BLOB))) VIRTUAL;
ALTER TABLE credential_registrations ADD COLUMN auth_charge_bytes INTEGER GENERATED ALWAYS AS (length(CAST(json_array(transaction_id,account_id,session_id,role,credential_revision,request_digest,response,expires_at) AS BLOB))) VIRTUAL;
ALTER TABLE pending_email_changes ADD COLUMN auth_charge_bytes INTEGER GENERATED ALWAYS AS (length(CAST(json_array(transaction_id,account_id,account_revision,normalized_email,delivery_email,token_hash,root_job_id,expires_at,consumed_at) AS BLOB))) VIRTUAL;
-- A session reserves four maximum safe timestamp fields plus their separators and the remembered flag
-- Renewing or revoking authority can reuse this envelope even at capacity
ALTER TABLE customer_sessions ADD COLUMN auth_charge_bytes INTEGER GENERATED ALWAYS AS (length(CAST(json_array(id,token_hash,account_id,device_id) AS BLOB)) + 70) VIRTUAL;

-- These account-scoped seeks also keep session renewal from searching unrelated devices or proofs
CREATE INDEX customer_sessions_rotation ON customer_sessions(account_id,device_id,revoked_at,id);
CREATE INDEX credential_registrations_session ON credential_registrations(session_id);
CREATE INDEX device_approvals_session ON device_approvals(approver_session_id);
-- Limit signup maintenance to one expired start without reading through issued verification receipts
CREATE INDEX pending_registrations_unfinished_expiry ON pending_registrations(expires_at,id) WHERE transaction_id IS NULL;

-- The view is a write-through accounting operation. No event or sensitive auth payload is retained here
CREATE VIEW auth_quota_deltas(account_id,byte_delta,row_delta,charge_project) AS SELECT NULL,0,0,0 WHERE 0;
CREATE TRIGGER auth_quota_apply INSTEAD OF INSERT ON auth_quota_deltas BEGIN
  INSERT INTO quota_counters(scope) SELECT NEW.account_id WHERE NEW.account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM quota_counters WHERE scope=NEW.account_id);
  UPDATE quota_counters SET metadata_bytes=metadata_bytes+NEW.byte_delta,metadata_rows=metadata_rows+NEW.row_delta
    WHERE scope=NEW.account_id OR (NEW.charge_project=1 AND scope='global');
END;

-- Devices and security notices were already charged to the project by their recovery triggers
-- Backfill each owner once per charging policy, including on a closed recovery target, under the migration transaction
DROP TRIGGER recovery_freeze_quota_counters_insert;
DROP TRIGGER recovery_freeze_quota_counters_update;
INSERT INTO auth_quota_deltas(account_id,byte_delta,row_delta,charge_project)
  SELECT owner,SUM(bytes),COUNT(*),project FROM (
    SELECT CASE WHEN kind<>'signup' THEN account_id END owner,auth_charge_bytes bytes,1 project FROM auth_transactions
    UNION ALL
    SELECT account_id owner,auth_charge_bytes bytes,1 project FROM credential_registrations
    UNION ALL
    SELECT account_id owner,auth_charge_bytes bytes,1 project FROM pending_email_changes
    UNION ALL
    SELECT account_id owner,auth_charge_bytes bytes,1 project FROM customer_sessions
  ) GROUP BY owner,project;
-- Keep each compound statement within D1's five-term limit
INSERT INTO auth_quota_deltas(account_id,byte_delta,row_delta,charge_project)
  SELECT owner,SUM(bytes),COUNT(*),project FROM (
    SELECT account_id owner,length(CAST(json_array(id,account_id,created_at,revoked_at) AS BLOB)) bytes,0 project FROM devices
    UNION ALL
    SELECT account_id owner,length(CAST(json_array(transaction_id,account_id,root_job_id,created_at) AS BLOB)) bytes,0 project FROM account_security_notices
  ) GROUP BY owner,project;
CREATE TRIGGER recovery_freeze_quota_counters_insert BEFORE INSERT ON quota_counters WHEN (SELECT state FROM recovery_control WHERE id=1) IN ('closed','verified') BEGIN SELECT RAISE(ABORT,'service_closed'); END;
CREATE TRIGGER recovery_freeze_quota_counters_update BEFORE UPDATE ON quota_counters WHEN (SELECT state FROM recovery_control WHERE id=1) IN ('closed','verified') BEGIN SELECT RAISE(ABORT,'service_closed'); END;

CREATE TRIGGER auth_quota_auth_transactions_insert AFTER INSERT ON auth_transactions BEGIN
  INSERT INTO auth_quota_deltas VALUES (CASE WHEN NEW.kind<>'signup' THEN NEW.account_id END,NEW.auth_charge_bytes,1,1);
END;
CREATE TRIGGER auth_quota_auth_transactions_delete AFTER DELETE ON auth_transactions BEGIN
  INSERT INTO auth_quota_deltas VALUES (CASE WHEN OLD.kind<>'signup' THEN OLD.account_id END,-OLD.auth_charge_bytes,-1,1);
END;
CREATE TRIGGER auth_quota_auth_transactions_update AFTER UPDATE ON auth_transactions
WHEN (CASE WHEN OLD.kind<>'signup' THEN OLD.account_id END) IS NOT (CASE WHEN NEW.kind<>'signup' THEN NEW.account_id END) OR OLD.auth_charge_bytes<>NEW.auth_charge_bytes BEGIN
  INSERT INTO auth_quota_deltas VALUES (CASE WHEN OLD.kind<>'signup' THEN OLD.account_id END,-OLD.auth_charge_bytes,-1,1),(CASE WHEN NEW.kind<>'signup' THEN NEW.account_id END,NEW.auth_charge_bytes,1,1);
END;

CREATE TRIGGER auth_quota_credential_registrations_insert AFTER INSERT ON credential_registrations BEGIN
  INSERT INTO auth_quota_deltas VALUES (NEW.account_id,NEW.auth_charge_bytes,1,1);
END;
CREATE TRIGGER auth_quota_credential_registrations_delete AFTER DELETE ON credential_registrations BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-OLD.auth_charge_bytes,-1,1);
END;
CREATE TRIGGER auth_quota_credential_registrations_update AFTER UPDATE ON credential_registrations
WHEN (OLD.account_id) IS NOT (NEW.account_id) OR OLD.auth_charge_bytes<>NEW.auth_charge_bytes BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-OLD.auth_charge_bytes,-1,1),(NEW.account_id,NEW.auth_charge_bytes,1,1);
END;

CREATE TRIGGER auth_quota_pending_email_changes_insert AFTER INSERT ON pending_email_changes BEGIN
  INSERT INTO auth_quota_deltas VALUES (NEW.account_id,NEW.auth_charge_bytes,1,1);
END;
CREATE TRIGGER auth_quota_pending_email_changes_delete AFTER DELETE ON pending_email_changes BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-OLD.auth_charge_bytes,-1,1);
END;
CREATE TRIGGER auth_quota_pending_email_changes_update AFTER UPDATE ON pending_email_changes
WHEN (OLD.account_id) IS NOT (NEW.account_id) OR OLD.auth_charge_bytes<>NEW.auth_charge_bytes BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-OLD.auth_charge_bytes,-1,1),(NEW.account_id,NEW.auth_charge_bytes,1,1);
END;

CREATE TRIGGER auth_quota_customer_sessions_insert AFTER INSERT ON customer_sessions BEGIN
  INSERT INTO auth_quota_deltas VALUES (NEW.account_id,NEW.auth_charge_bytes,1,1);
END;
CREATE TRIGGER auth_quota_customer_sessions_delete AFTER DELETE ON customer_sessions BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-OLD.auth_charge_bytes,-1,1);
END;
CREATE TRIGGER auth_quota_customer_sessions_update AFTER UPDATE ON customer_sessions
WHEN (OLD.account_id) IS NOT (NEW.account_id) OR OLD.auth_charge_bytes<>NEW.auth_charge_bytes BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-OLD.auth_charge_bytes,-1,1),(NEW.account_id,NEW.auth_charge_bytes,1,1);
END;

CREATE TRIGGER auth_quota_devices_insert AFTER INSERT ON devices BEGIN
  INSERT INTO auth_quota_deltas VALUES (NEW.account_id,length(CAST(json_array(NEW.id,NEW.account_id,NEW.created_at,NEW.revoked_at) AS BLOB)),1,0);
END;
CREATE TRIGGER auth_quota_devices_delete AFTER DELETE ON devices BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-length(CAST(json_array(OLD.id,OLD.account_id,OLD.created_at,OLD.revoked_at) AS BLOB)),-1,0);
END;
CREATE TRIGGER auth_quota_devices_update AFTER UPDATE ON devices
WHEN (OLD.account_id) IS NOT (NEW.account_id) OR length(CAST(json_array(OLD.id,OLD.account_id,OLD.created_at,OLD.revoked_at) AS BLOB))<>length(CAST(json_array(NEW.id,NEW.account_id,NEW.created_at,NEW.revoked_at) AS BLOB)) BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-length(CAST(json_array(OLD.id,OLD.account_id,OLD.created_at,OLD.revoked_at) AS BLOB)),-1,0),(NEW.account_id,length(CAST(json_array(NEW.id,NEW.account_id,NEW.created_at,NEW.revoked_at) AS BLOB)),1,0);
END;

CREATE TRIGGER auth_quota_account_security_notices_insert AFTER INSERT ON account_security_notices BEGIN
  INSERT INTO auth_quota_deltas VALUES (NEW.account_id,length(CAST(json_array(NEW.transaction_id,NEW.account_id,NEW.root_job_id,NEW.created_at) AS BLOB)),1,0);
END;
CREATE TRIGGER auth_quota_account_security_notices_delete AFTER DELETE ON account_security_notices BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-length(CAST(json_array(OLD.transaction_id,OLD.account_id,OLD.root_job_id,OLD.created_at) AS BLOB)),-1,0);
END;
CREATE TRIGGER auth_quota_account_security_notices_update AFTER UPDATE ON account_security_notices
WHEN (OLD.account_id) IS NOT (NEW.account_id) OR length(CAST(json_array(OLD.transaction_id,OLD.account_id,OLD.root_job_id,OLD.created_at) AS BLOB))<>length(CAST(json_array(NEW.transaction_id,NEW.account_id,NEW.root_job_id,NEW.created_at) AS BLOB)) BEGIN
  INSERT INTO auth_quota_deltas VALUES (OLD.account_id,-length(CAST(json_array(OLD.transaction_id,OLD.account_id,OLD.root_job_id,OLD.created_at) AS BLOB)),-1,0),(NEW.account_id,length(CAST(json_array(NEW.transaction_id,NEW.account_id,NEW.root_job_id,NEW.created_at) AS BLOB)),1,0);
END;
