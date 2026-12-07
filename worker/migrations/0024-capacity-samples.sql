-- Serving-environment observations stay outside the backup projection and the quota they measure
-- Five-minute slots cover both endpoints of an hour; each holds one bounded page of quota scopes
CREATE TABLE capacity_samples (
  slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 0 AND 12),
  sampled_at INTEGER NOT NULL,
  generation TEXT NOT NULL,
  used_bytes INTEGER NOT NULL CHECK(typeof(used_bytes)='integer' AND used_bytes>=0),
  complete INTEGER NOT NULL CHECK(complete IN (0,1)),
  sweep_end INTEGER NOT NULL,
  next_row INTEGER,
  counters TEXT NOT NULL CHECK(json_valid(counters) AND json_type(counters)='array' AND json_array_length(counters)<=128)
);
