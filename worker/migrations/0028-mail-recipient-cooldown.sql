-- Short-lived dispatch authority belongs to the serving environment; no recipient address is retained
CREATE TABLE email_recipient_cooldowns (
  mailbox_key TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX email_recipient_cooldown_expiry ON email_recipient_cooldowns(expires_at);
