import { Pool, type PoolClient } from 'pg';
import type {
  ReserveUploadResult,
  StoredVaultFile,
  StoredVaultSession,
  VaultRepository,
} from '../vaultService.js';

interface SessionRow {
  delete_after: number;
  id: string;
  code: string;
  owner_secret_hash: string;
  device_name: string;
  quota_bytes: string;
  used_bytes: string;
  created_at: Date;
  expires_at: Date;
}

interface FileRow {
  id: string;
  session_id: string;
  object_key: string;
  file_name: string;
  mime_type: string;
  size_bytes: string;
  status: 'uploading' | 'ready';
  uploaded_by: string;
  created_at: Date;
  expires_at: Date;
}

function mapSession(row: SessionRow): StoredVaultSession {
  return {
    id: row.id,
    code: row.code,
    deleteAfter: row.delete_after,
    ownerSecretHash: row.owner_secret_hash,
    deviceName: row.device_name,
    quotaBytes: Number(row.quota_bytes),
    usedBytes: Number(row.used_bytes),
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
  };
}

function mapFile(row: FileRow): StoredVaultFile {
  return {
    id: row.id,
    sessionId: row.session_id,
    objectKey: row.object_key,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    status: row.status,
    uploadedBy: row.uploaded_by,
    createdAt: new Date(row.created_at),
    expiresAt: new Date(row.expires_at),
  };
}

export class PostgresVaultRepository implements VaultRepository {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    const isLocal =
      connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
    this.pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
    });
  }

  // Check connectivity/schema access without reading any user rows or writing.
  public async checkReadiness(): Promise<void> {
    // node-postgres supports a per-query timeout in its runtime query config.
    const query = {
      text: 'SELECT 1 FROM vault_sessions, vault_files, vault_receipts LIMIT 0',
      query_timeout: 5_000,
    };
    await this.pool.query(query);
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }

  public async createSession(params: {
    deleteAfter?: number;
    id: string;
    code: string;
    ownerSecretHash: string;
    deviceName: string;
    quotaBytes: number;
    expiresAt: Date;
  }): Promise<StoredVaultSession> {
    const { rows } = await this.pool.query<SessionRow>(
      `INSERT INTO vault_sessions (id, code, owner_secret_hash, device_name, quota_bytes, used_bytes, expires_at, delete_after)
       VALUES ($1, $2, $3, $4, $5, 0, $6, $7)
       RETURNING id, code, owner_secret_hash, device_name, quota_bytes, used_bytes, created_at, expires_at, delete_after`,
      [
        params.id,
        params.code,
        params.ownerSecretHash,
        params.deviceName,
        params.quotaBytes,
        params.expiresAt,
        params.deleteAfter ?? 0,
      ],
    );
    return mapSession(rows[0]);
  }

  public async findSessionWithFilesByCode(code: string): Promise<{
    session: StoredVaultSession;
    files: StoredVaultFile[];
  } | null> {
    const sessionRes = await this.pool.query<SessionRow>(
      `SELECT id, code, owner_secret_hash, device_name, quota_bytes, used_bytes, created_at, expires_at, delete_after
       FROM vault_sessions
       WHERE code = $1`,
      [code],
    );
    if (sessionRes.rows.length === 0) return null;

    const session = mapSession(sessionRes.rows[0]);
    const fileRes = await this.pool.query<FileRow>(
      `SELECT id, session_id, object_key, file_name, mime_type, size_bytes, status, uploaded_by, created_at, expires_at
       FROM vault_files
       WHERE session_id = $1
       ORDER BY created_at DESC`,
      [session.id],
    );

    return {
      session,
      files: fileRes.rows.map(mapFile),
    };
  }

  public async reserveFileUpload(params: {
    code: string;
    fileId: string;
    objectKey: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedBy: string;
    staleBefore: Date;
    now: Date;
    globalMaxBytes: number;
  }): Promise<
    | { ok: true; data: ReserveUploadResult }
    | {
        ok: false;
        reason: 'NOT_FOUND' | 'EXPIRED' | 'QUOTA_EXCEEDED' | 'GLOBAL_STORAGE_FULL';
        remainingBytes?: number;
        quotaBytes?: number;
        globalRemainingBytes?: number;
      }
  > {
    return this.withTransaction(async (client) => {
      // Serialize upload reservations atomically to strictly enforce both per-session (500 MB) and global (<10 GB) caps
      await client.query(`SELECT pg_advisory_xact_lock(72409500)`);

      const sessionRes = await client.query<SessionRow>(
        `SELECT id, code, owner_secret_hash, device_name, quota_bytes, used_bytes, created_at, expires_at, delete_after
         FROM vault_sessions
         WHERE code = $1
         FOR UPDATE`,
        [params.code],
      );

      if (sessionRes.rows.length === 0) {
        return { ok: false as const, reason: 'NOT_FOUND' as const };
      }

      const session = mapSession(sessionRes.rows[0]);
      if (session.expiresAt.getTime() <= params.now.getTime()) {
        return { ok: false as const, reason: 'EXPIRED' as const };
      }

      // Reclaim stale uploading reservations across all sessions so abandoned uploads never waste the 10 GB budget
      const reclaimedRes = await client.query<{ object_key: string; session_id: string }>(
        `DELETE FROM vault_files
         WHERE status = 'uploading' AND created_at < $1
         RETURNING object_key, session_id`,
        [params.staleBefore],
      );
      const reclaimedObjectKeys = reclaimedRes.rows.map((r) => r.object_key);

      // Also drop already-expired sessions so their bytes immediately free up global free-tier space
      const expiredRes = await client.query<{ id: string }>(
        `SELECT id FROM vault_sessions WHERE expires_at <= $1`,
        [params.now],
      );
      const expiredIds = expiredRes.rows.map((r) => r.id);
      if (expiredIds.length > 0) {
        const expKeysRes = await client.query<{ object_key: string }>(
          `SELECT object_key FROM vault_files WHERE session_id = ANY($1::text[])`,
          [expiredIds],
        );
        reclaimedObjectKeys.push(...expKeysRes.rows.map((r) => r.object_key));
        await client.query(`DELETE FROM vault_sessions WHERE id = ANY($1::text[])`, [expiredIds]);
      }

      const sumRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(size_bytes), 0) AS total
         FROM vault_files
         WHERE session_id = $1`,
        [session.id],
      );
      const currentUsed = Number(sumRes.rows[0]?.total ?? 0);

      if (currentUsed + params.sizeBytes > session.quotaBytes) {
        await client.query(`UPDATE vault_sessions SET used_bytes = $2 WHERE id = $1`, [
          session.id,
          currentUsed,
        ]);
        return {
          ok: false as const,
          reason: 'QUOTA_EXCEEDED' as const,
          remainingBytes: Math.max(0, session.quotaBytes - currentUsed),
          quotaBytes: session.quotaBytes,
        };
      }

      const globalSumRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(size_bytes), 0) AS total FROM vault_files`,
      );
      const globalUsed = Number(globalSumRes.rows[0]?.total ?? 0);

      if (globalUsed + params.sizeBytes > params.globalMaxBytes) {
        return {
          ok: false as const,
          reason: 'GLOBAL_STORAGE_FULL' as const,
          globalRemainingBytes: Math.max(0, params.globalMaxBytes - globalUsed),
        };
      }

      const insertRes = await client.query<FileRow>(
        `INSERT INTO vault_files (id, session_id, object_key, file_name, mime_type, size_bytes, status, uploaded_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'uploading', $7, $8)
         RETURNING id, session_id, object_key, file_name, mime_type, size_bytes, status, uploaded_by, created_at, expires_at`,
        [
          params.fileId,
          session.id,
          params.objectKey,
          params.fileName,
          params.mimeType,
          params.sizeBytes,
          params.uploadedBy,
          session.expiresAt,
        ],
      );

      const nextUsed = currentUsed + params.sizeBytes;
      await client.query(`UPDATE vault_sessions SET used_bytes = $2 WHERE id = $1`, [
        session.id,
        nextUsed,
      ]);

      return {
        ok: true as const,
        data: {
          file: mapFile(insertRes.rows[0]),
          usedBytes: nextUsed,
          quotaBytes: session.quotaBytes,
          reclaimedObjectKeys,
        },
      };
    });
  }

  public async markFileReady(params: {
    code: string;
    fileId: string;
    verifiedSizeBytes: number;
  }): Promise<StoredVaultFile | null> {
    return this.withTransaction(async (client) => {
      const sessionRes = await client.query<{ id: string }>(
        `SELECT id FROM vault_sessions WHERE code = $1 FOR UPDATE`,
        [params.code],
      );
      if (sessionRes.rows.length === 0) return null;
      const sessionId = sessionRes.rows[0].id;

      const updated = await client.query<FileRow>(
        `UPDATE vault_files
         SET status = 'ready', size_bytes = $3
         WHERE id = $1 AND session_id = $2
         RETURNING id, session_id, object_key, file_name, mime_type, size_bytes, status, uploaded_by, created_at, expires_at`,
        [params.fileId, sessionId, params.verifiedSizeBytes],
      );
      if (updated.rows.length === 0) return null;

      await client.query(
        `UPDATE vault_sessions
         SET used_bytes = COALESCE((SELECT SUM(size_bytes) FROM vault_files WHERE session_id = $1), 0)
         WHERE id = $1`,
        [sessionId],
      );

      return mapFile(updated.rows[0]);
    });
  }

  public async findFileByCodeAndId(
    code: string,
    fileId: string,
  ): Promise<{
    session: StoredVaultSession;
    file: StoredVaultFile;
  } | null> {
    const sessionRes = await this.pool.query<SessionRow>(
      `SELECT id, code, owner_secret_hash, device_name, quota_bytes, used_bytes, created_at, expires_at, delete_after
       FROM vault_sessions
       WHERE code = $1`,
      [code],
    );
    if (sessionRes.rows.length === 0) return null;

    const session = mapSession(sessionRes.rows[0]);
    const fileRes = await this.pool.query<FileRow>(
      `SELECT id, session_id, object_key, file_name, mime_type, size_bytes, status, uploaded_by, created_at, expires_at
       FROM vault_files
       WHERE id = $1 AND session_id = $2`,
      [fileId, session.id],
    );
    if (fileRes.rows.length === 0) return null;

    return {
      session,
      file: mapFile(fileRes.rows[0]),
    };
  }

  public async deleteFile(
    code: string,
    fileId: string,
    receiver?: string,
  ): Promise<{
    deletedObjectKey: string;
    sessionId: string;
  } | null> {
    return this.withTransaction(async (client) => {
      const sessionRes = await client.query<{ id: string; delete_after: number }>(
        `SELECT id, delete_after FROM vault_sessions WHERE code = $1 FOR UPDATE`,
        [code],
      );
      if (sessionRes.rows.length === 0) return null;
      const sessionId = sessionRes.rows[0].id;

      // The session lock serializes receipt counting, quota updates and deletion.
      if (receiver !== undefined) {
        const target = sessionRes.rows[0].delete_after;
        if (!target) return null;
        await client.query(
          `INSERT INTO vault_receipts(file_id, receiver)
           SELECT id, $3 FROM vault_files WHERE id=$1 AND session_id=$2 AND status='ready'
           ON CONFLICT DO NOTHING`,
          [fileId, sessionId, receiver],
        );
        const receipts = await client.query(
          'SELECT count(*) AS n FROM vault_receipts WHERE file_id=$1',
          [fileId],
        );
        if (Number(receipts.rows[0].n) < target) return null;
      }

      const delRes = await client.query<{ object_key: string }>(
        `DELETE FROM vault_files
         WHERE id = $1 AND session_id = $2
         RETURNING object_key`,
        [fileId, sessionId],
      );
      if (delRes.rows.length === 0) return null;

      await client.query(
        `UPDATE vault_sessions
         SET used_bytes = COALESCE((SELECT SUM(size_bytes) FROM vault_files WHERE session_id = $1), 0)
         WHERE id = $1`,
        [sessionId],
      );

      return {
        deletedObjectKey: delRes.rows[0].object_key,
        sessionId,
      };
    });
  }

  public async getGlobalUsedBytes(): Promise<number> {
    const res = await this.pool.query<{ total: string }>(
      `SELECT COALESCE(SUM(size_bytes), 0) AS total FROM vault_files`,
    );
    return Number(res.rows[0]?.total ?? 0);
  }

  public async deleteSessionById(sessionId: string): Promise<string[]> {
    return this.withTransaction(async (client) => {
      const keysRes = await client.query<{ object_key: string }>(
        `SELECT object_key FROM vault_files WHERE session_id = $1`,
        [sessionId],
      );
      await client.query(`DELETE FROM vault_sessions WHERE id = $1`, [sessionId]);
      return keysRes.rows.map((r) => r.object_key);
    });
  }

  public async purgeExpired(
    now: Date,
    staleUploadBefore: Date,
  ): Promise<{
    deletedObjectKeys: string[];
    expiredSessionCount: number;
    reclaimedUploadCount: number;
  }> {
    return this.withTransaction(async (client) => {
      const expiredSessionIdsRes = await client.query<{ id: string }>(
        `SELECT id FROM vault_sessions WHERE expires_at <= $1`,
        [now],
      );
      const expiredIds = expiredSessionIdsRes.rows.map((r) => r.id);

      let expiredKeys: string[] = [];
      if (expiredIds.length > 0) {
        const fileKeysRes = await client.query<{ object_key: string }>(
          `SELECT object_key FROM vault_files WHERE session_id = ANY($1::text[])`,
          [expiredIds],
        );
        expiredKeys = fileKeysRes.rows.map((r) => r.object_key);
        await client.query(`DELETE FROM vault_sessions WHERE id = ANY($1::text[])`, [expiredIds]);
      }

      // Also reclaim stale uploading rows on still-active sessions
      const staleRes = await client.query<{ object_key: string; session_id: string }>(
        `DELETE FROM vault_files
         WHERE status = 'uploading' AND created_at < $1
         RETURNING object_key, session_id`,
        [staleUploadBefore],
      );

      const affectedSessionIds = Array.from(new Set(staleRes.rows.map((r) => r.session_id)));
      for (const sid of affectedSessionIds) {
        await client.query(
          `UPDATE vault_sessions
           SET used_bytes = COALESCE((SELECT SUM(size_bytes) FROM vault_files WHERE session_id = $1), 0)
           WHERE id = $1`,
          [sid],
        );
      }

      return {
        deletedObjectKeys: [...expiredKeys, ...staleRes.rows.map((r) => r.object_key)],
        expiredSessionCount: expiredIds.length,
        reclaimedUploadCount: staleRes.rows.length,
      };
    });
  }

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
