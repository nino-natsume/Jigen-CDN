ALTER TABLE certificate_requests ADD COLUMN certificate_valid_to TEXT;
ALTER TABLE certificate_requests ADD COLUMN certificate_domains TEXT;
ALTER TABLE certificate_requests ADD COLUMN issued_at TEXT;
