-- 001_init: esquema inicial (TECHNICAL_SPECIFICATION §13, ADR-008).
-- Aplicado por user_version; não editar depois de publicado: crie 002_*.sql.

CREATE TABLE games (
  id           TEXT PRIMARY KEY,
  store        TEXT,
  title        TEXT,
  install_dir  TEXT,
  build_id     TEXT,
  engine       TEXT,
  confidence   REAL,
  scanned_at   TEXT
);

CREATE TABLE projects (
  id           TEXT PRIMARY KEY,
  game_id      TEXT,
  path         TEXT,
  source_lang  TEXT,
  target_lang  TEXT,
  adapter_id   TEXT,
  updated_at   TEXT
);

CREATE TABLE jobs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT,
  kind         TEXT,
  state        TEXT,
  progress     REAL,
  started_at   TEXT,
  finished_at  TEXT,
  error        TEXT
);

CREATE TABLE checkpoints (
  job_id       TEXT,
  batch_id     TEXT,
  state        TEXT,
  attempts     INTEGER,
  usage_json   TEXT,
  PRIMARY KEY (job_id, batch_id)
);

CREATE TABLE tm_entries (
  id           INTEGER PRIMARY KEY,
  source_lang  TEXT,
  target_lang  TEXT,
  source_hash  TEXT,
  source       TEXT,
  target       TEXT,
  provider     TEXT,
  quality      TEXT,
  created_at   TEXT
);

CREATE INDEX tm_lookup ON tm_entries (source_lang, target_lang, source_hash);

-- Busca fuzzy (M2). External-content FTS5: os triggers mantêm o índice sincronizado.
CREATE VIRTUAL TABLE tm_fts USING fts5(source, content='tm_entries', content_rowid='id');

CREATE TRIGGER tm_entries_ai AFTER INSERT ON tm_entries BEGIN
  INSERT INTO tm_fts(rowid, source) VALUES (new.id, new.source);
END;

CREATE TRIGGER tm_entries_ad AFTER DELETE ON tm_entries BEGIN
  INSERT INTO tm_fts(tm_fts, rowid, source) VALUES ('delete', old.id, old.source);
END;

CREATE TRIGGER tm_entries_au AFTER UPDATE ON tm_entries BEGIN
  INSERT INTO tm_fts(tm_fts, rowid, source) VALUES ('delete', old.id, old.source);
  INSERT INTO tm_fts(rowid, source) VALUES (new.id, new.source);
END;

CREATE TABLE cache (
  key          TEXT PRIMARY KEY,   -- sha256(provider+model+prompt)
  value        TEXT,
  created_at   TEXT
);

CREATE TABLE usage (
  job_id         TEXT,
  provider       TEXT,
  model          TEXT,
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  cost_usd       REAL,
  at             TEXT
);
