CREATE TABLE IF NOT EXISTS vault_sessions (
  id TEXT PRIMARY KEY,
  code VARCHAR(8) NOT NULL UNIQUE,
  owner_secret_hash TEXT NOT NULL,
  device_name VARCHAR(64) NOT NULL,
  quota_bytes BIGINT NOT NULL DEFAULT 524288000,
  used_bytes BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vault_sessions_expires_at
  ON vault_sessions (expires_at);

CREATE TABLE IF NOT EXISTS vault_files (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES vault_sessions(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(160) NOT NULL DEFAULT 'application/octet-stream',
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  status VARCHAR(16) NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  uploaded_by VARCHAR(64) NOT NULL DEFAULT 'Pengirim',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vault_files_session_status
  ON vault_files (session_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vault_files_expires_at
  ON vault_files (expires_at);

ALTER TABLE vault_sessions ADD COLUMN IF NOT EXISTS delete_after SMALLINT NOT NULL DEFAULT 0 CHECK (delete_after BETWEEN 0 AND 32);
CREATE TABLE IF NOT EXISTS vault_receipts (
  file_id TEXT NOT NULL REFERENCES vault_files(id) ON DELETE CASCADE,
  receiver TEXT NOT NULL,
  PRIMARY KEY(file_id, receiver)
);
