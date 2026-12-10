-- In-flight OIDC authorization requests (10 min). state is stored hashed; the PKCE verifier and nonce are single-use and
-- bound to the initiating browser through a hashed httpOnly cookie value. Rows are deleted on first use (replay-proof).
-- Rollback: DROP TABLE sso_auth_requests;
CREATE TABLE IF NOT EXISTS sso_auth_requests (
  state_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier_ciphertext TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sso_auth_requests_expiry ON sso_auth_requests (expires_at);
