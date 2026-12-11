CREATE TABLE hosting_preflight (
  run_id TEXT PRIMARY KEY,
  marker INTEGER NOT NULL CHECK (marker IN (0,1)),
  observed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
