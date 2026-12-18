-- Additive migration. No rewrite of translations, old checkpoints or cached responses.
ALTER TABLE checkpoints ADD COLUMN identities_json TEXT;
CREATE TABLE cache_owners (
  cache_key TEXT NOT NULL REFERENCES cache(key) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  PRIMARY KEY(cache_key, project_id)
);
CREATE INDEX cache_owners_by_project ON cache_owners(project_id);
CREATE INDEX jobs_by_project ON jobs(project_id);
CREATE INDEX usage_by_job ON usage(job_id);
-- Empty owner denotes a legacy shared entry of unknown provenance.
INSERT INTO cache_owners(cache_key, project_id) SELECT key, '' FROM cache;
CREATE TABLE removal_queue(project_id TEXT PRIMARY KEY);
CREATE TABLE project_limits(project_id TEXT PRIMARY KEY, token_limit INTEGER NOT NULL CHECK (token_limit > 0));
ALTER TABLE usage ADD COLUMN cached_input INTEGER;
ALTER TABLE usage ADD COLUMN task TEXT;
CREATE TABLE usage_reservations (
  job_id TEXT NOT NULL, request_id TEXT NOT NULL, estimate INTEGER NOT NULL,
  state TEXT NOT NULL, task TEXT NOT NULL, PRIMARY KEY(job_id, request_id)
);
