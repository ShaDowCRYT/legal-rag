-- Phase 5B: smoke tests against a deployed server are logged with source 'smoke',
-- so they can be told apart from real users ('api') and the evaluation ('eval').
ALTER TABLE query_logs DROP CONSTRAINT query_logs_source_check;
ALTER TABLE query_logs ADD CONSTRAINT query_logs_source_check CHECK (source IN ('api', 'eval', 'smoke'));
