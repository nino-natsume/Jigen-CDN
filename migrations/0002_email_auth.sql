ALTER TABLE accounts ADD COLUMN email_verified_at TEXT;
ALTER TABLE accounts ADD COLUMN verification_code_hash TEXT;
ALTER TABLE accounts ADD COLUMN verification_expires_at INTEGER;
ALTER TABLE accounts ADD COLUMN verification_sent_at INTEGER;
ALTER TABLE accounts ADD COLUMN verification_purpose TEXT;

-- Existing accounts are grandfathered in; new registrations must verify their email.
UPDATE accounts SET email_verified_at=created_at WHERE email_verified_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_accounts_email_verified ON accounts(email_verified_at, status);
