-- Nonunique expression indexes preserve preexisting mailbox aliases and restore data unchanged
-- Their normalized email remains the login identity. Only new admissions use these keys
CREATE INDEX accounts_mailbox ON accounts(
  CASE WHEN substr(normalized_email,instr(normalized_email,'@')+1) IN ('gmail.com','googlemail.com')
    THEN replace(substr(normalized_email,1,instr(replace(normalized_email,'@','+'),'+')-1),'.','') || '@gmail.com'
    ELSE normalized_email END
);
CREATE INDEX pending_registrations_mailbox ON pending_registrations(
  CASE WHEN substr(normalized_email,instr(normalized_email,'@')+1) IN ('gmail.com','googlemail.com')
    THEN replace(substr(normalized_email,1,instr(replace(normalized_email,'@','+'),'+')-1),'.','') || '@gmail.com'
    ELSE normalized_email END, expires_at
);
CREATE INDEX pending_email_changes_mailbox ON pending_email_changes(
  CASE WHEN substr(normalized_email,instr(normalized_email,'@')+1) IN ('gmail.com','googlemail.com')
    THEN replace(substr(normalized_email,1,instr(replace(normalized_email,'@','+'),'+')-1),'.','') || '@gmail.com'
    ELSE normalized_email END, expires_at
) WHERE consumed_at IS NULL;
