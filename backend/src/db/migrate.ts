import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

export function loadSchemaSql(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(currentDir, 'schema.sql'),
    path.resolve(process.cwd(), 'src/db/schema.sql'),
    path.resolve(process.cwd(), 'backend/src/db/schema.sql'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }

  // Fallback embedded DDL when running compiled dist/ without copying .sql
  return `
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
CREATE INDEX IF NOT EXISTS idx_vault_sessions_expires_at ON vault_sessions (expires_at);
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
CREATE INDEX IF NOT EXISTS idx_vault_files_session_status ON vault_files (session_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vault_files_expires_at ON vault_files (expires_at);
ALTER TABLE vault_sessions ADD COLUMN IF NOT EXISTS delete_after SMALLINT NOT NULL DEFAULT 0 CHECK (delete_after BETWEEN 0 AND 32);
CREATE TABLE IF NOT EXISTS vault_receipts (
  file_id TEXT NOT NULL REFERENCES vault_files(id) ON DELETE CASCADE,
  receiver TEXT NOT NULL,
  PRIMARY KEY(file_id, receiver)
);
`;
}

export async function runSchemaMigration(connectionString: string): Promise<void> {
  const client = new Client({
    connectionString,
    ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? undefined
      : { rejectUnauthorized: false },
  });

  await client.connect();
  try {
    await client.query(loadSchemaSql());
  } finally {
    await client.end();
  }
}

// Allow direct CLI execution: `npm run db:migrate --workspace=backend`
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  // Per Neon best practices, prefer direct/unpooled connection string for schema migrations
  const dbUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error('[db:migrate] DATABASE_URL_UNPOOLED atau DATABASE_URL belum diatur.');
    process.exit(1);
  }
  runSchemaMigration(dbUrl)
    .then(() => {
      console.log('[db:migrate] Schema Neon Postgres berhasil diterapkan.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[db:migrate] Gagal menjalankan migrasi:', err);
      process.exit(1);
    });
}
