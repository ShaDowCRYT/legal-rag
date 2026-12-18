-- 002_rate_limits: Postgres-based rate limiting for POST /v1/chat (Phase 2).
-- One row per client and fixed time window. client_key is a SHA-256 hash of the
-- client's IP address (the IP is never stored).

CREATE TABLE rate_limits (
  client_key   text        NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer     NOT NULL CHECK (count >= 1),
  PRIMARY KEY (client_key, window_start)
);

-- Old windows can be deleted with: DELETE FROM rate_limits WHERE window_start < now() - interval '1 day';
CREATE INDEX rate_limits_window_start_idx ON rate_limits (window_start);
