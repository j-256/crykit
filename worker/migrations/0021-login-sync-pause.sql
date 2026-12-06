-- Admission belongs to the serving environment so restoring a snapshot cannot clear an incident pause
CREATE TABLE customer_access_control (
  id INTEGER PRIMARY KEY CHECK(id=1),
  login_sync_paused INTEGER NOT NULL CHECK(login_sync_paused IN (0,1))
);
INSERT INTO customer_access_control(id,login_sync_paused) VALUES (1,0);
