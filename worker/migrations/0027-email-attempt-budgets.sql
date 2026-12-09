-- Each leased attempt can reach the provider. Count even a lost lease or a rejection
-- Rebuild from retained audit rows so existing attempts and restored snapshots count
CREATE TABLE email_attempt_days (
  day INTEGER PRIMARY KEY,
  attempts INTEGER NOT NULL CHECK(typeof(attempts)='integer' AND attempts>=0)
);
INSERT INTO email_attempt_days
  SELECT created_at / 86400000, COUNT(*) FROM email_audit WHERE stage='leased' GROUP BY created_at / 86400000;
CREATE TRIGGER email_attempt_day_insert AFTER INSERT ON email_audit WHEN NEW.stage='leased' BEGIN
  INSERT INTO email_attempt_days(day,attempts) VALUES(NEW.created_at / 86400000,1)
  ON CONFLICT(day) DO UPDATE SET attempts=attempts+1;
END;
CREATE TRIGGER email_attempt_day_delete AFTER DELETE ON email_audit WHEN OLD.stage='leased' BEGIN
  UPDATE email_attempt_days SET attempts=attempts-1 WHERE day=OLD.created_at / 86400000;
  DELETE FROM email_attempt_days WHERE day=OLD.created_at / 86400000 AND attempts=0;
END;
-- Older jobs have no queue classification. The linked authority identifies their security notice
CREATE INDEX account_security_notice_root ON account_security_notices(root_job_id);
CREATE INDEX email_jobs_waiting_age ON email_jobs(created_at) WHERE state IN ('queued','waiting') AND eligible=1;

-- This derived schedule tracks the immutable kind separately from encrypted transport data
-- Recreate it from restored queues and security authority in either insertion order
CREATE TABLE email_security_schedule (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES email_jobs(id) ON DELETE CASCADE,
  due_at INTEGER
);
CREATE INDEX email_security_due ON email_security_schedule(due_at, job_id) WHERE due_at IS NOT NULL;
CREATE VIEW email_security_candidates AS SELECT id AS job_id, COALESCE(resend_of,id) AS root_id,
  CASE WHEN state IN ('queued','waiting') AND eligible=1 THEN next_attempt_at END AS due_at FROM email_jobs;
INSERT INTO email_security_schedule SELECT job_id,due_at FROM email_security_candidates c
  WHERE EXISTS (SELECT 1 FROM account_security_notices WHERE root_job_id=c.root_id);
CREATE TRIGGER email_security_job_insert AFTER INSERT ON email_jobs
WHEN EXISTS (SELECT 1 FROM account_security_notices WHERE root_job_id=COALESCE(NEW.resend_of,NEW.id)) BEGIN
  INSERT OR IGNORE INTO email_security_schedule SELECT job_id,due_at FROM email_security_candidates WHERE job_id=NEW.id;
END;
CREATE TRIGGER email_security_queued_audit AFTER INSERT ON email_audit WHEN NEW.stage='queued' AND NEW.code='SECURITY_NOTICE' BEGIN
  INSERT OR IGNORE INTO email_security_schedule SELECT job_id,due_at FROM email_security_candidates WHERE job_id=NEW.job_id;
END;
CREATE TRIGGER email_security_authority_insert AFTER INSERT ON account_security_notices BEGIN
  INSERT OR IGNORE INTO email_security_schedule SELECT job_id,due_at FROM email_security_candidates
    WHERE job_id=NEW.root_job_id OR job_id IN (SELECT id FROM email_jobs WHERE resend_of=NEW.root_job_id);
END;
CREATE TRIGGER email_security_job_update AFTER UPDATE OF next_attempt_at,state,eligible ON email_jobs BEGIN
  UPDATE email_security_schedule SET due_at=CASE WHEN NEW.state IN ('queued','waiting') AND NEW.eligible=1 THEN NEW.next_attempt_at END WHERE job_id=NEW.id;
END;

-- Separate ordered streams avoid sorting a large backlog before applying the batch limit
CREATE INDEX email_dispatch_lost ON email_jobs(lease_until,id) WHERE state='running';
CREATE INDEX email_dispatch_expired ON email_jobs(expires_at,id) WHERE state IN ('queued','waiting');
CREATE INDEX email_dispatch_invalid ON email_jobs(created_at,id) WHERE state IN ('queued','waiting') AND eligible=0;
CREATE INDEX email_dispatch_due ON email_jobs(next_attempt_at,id) WHERE state IN ('queued','waiting') AND eligible=1;
CREATE INDEX email_dispatch_pause ON email_jobs(next_attempt_at,id) WHERE state IN ('queued','waiting') AND eligible=1 AND delivery!='paused';

-- The sweep also runs on every tick, including when the whole delivery backlog is live
CREATE INDEX email_payload_retention ON email_jobs(expires_at,id) WHERE payload IS NOT NULL;
CREATE INDEX email_terminal_retention ON email_jobs(updated_at,expires_at,id,resend_of) WHERE state IN ('failed','complete');
CREATE INDEX email_audit_job ON email_audit(job_id);
