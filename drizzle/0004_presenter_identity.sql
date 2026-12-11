CREATE TABLE presenter_login_attempts (
  browser_hash TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX presenter_login_expiry ON presenter_login_attempts(expires_at);
--> statement-breakpoint
CREATE TABLE presenter_sessions (
  token_hash TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX presenter_session_expiry ON presenter_sessions(expires_at);
