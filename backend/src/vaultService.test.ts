import assert from 'node:assert/strict';
import test from 'node:test';
import type { ObjectStorageClient } from './r2Storage.js';
import {
  DEFAULT_VAULT_QUOTA_BYTES,
  VaultService,
  VaultServiceError,
  type ReserveUploadResult,
  type StoredVaultFile,
  type StoredVaultSession,
  type VaultRepository,
} from './vaultService.js';

class InMemoryVaultRepo implements VaultRepository {
  private readonly sessions = new Map<string, StoredVaultSession>();
  private readonly files = new Map<string, StoredVaultFile>();

  async createSession(params: {
    id: string;
    code: string;
    ownerSecretHash: string;
    deviceName: string;
    quotaBytes: number;
    expiresAt: Date;
  }): Promise<StoredVaultSession> {
    const session: StoredVaultSession = {
      id: params.id,
      code: params.code,
      ownerSecretHash: params.ownerSecretHash,
      deviceName: params.deviceName,
      quotaBytes: params.quotaBytes,
      usedBytes: 0,
      createdAt: new Date(),
      expiresAt: params.expiresAt,
    };
    this.sessions.set(session.id, session);
    return { ...session };
  }

  async findSessionWithFilesByCode(code: string) {
    const session = Array.from(this.sessions.values()).find((s) => s.code === code);
    if (!session) return null;
    const files = Array.from(this.files.values()).filter((f) => f.sessionId === session.id);
    return { session: { ...session }, files: files.map((f) => ({ ...f })) };
  }

  async reserveFileUpload(params: {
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
    const session = Array.from(this.sessions.values()).find((s) => s.code === params.code);
    if (!session) return { ok: false, reason: 'NOT_FOUND' };
    if (session.expiresAt.getTime() <= params.now.getTime())
      return { ok: false, reason: 'EXPIRED' };

    const reclaimedObjectKeys: string[] = [];
    for (const [fid, f] of this.files.entries()) {
      if (f.status === 'uploading' && f.createdAt.getTime() < params.staleBefore.getTime()) {
        reclaimedObjectKeys.push(f.objectKey);
        this.files.delete(fid);
      }
    }

    const currentUsed = Array.from(this.files.values())
      .filter((f) => f.sessionId === session.id)
      .reduce((sum, f) => sum + f.sizeBytes, 0);

    if (currentUsed + params.sizeBytes > session.quotaBytes) {
      session.usedBytes = currentUsed;
      return {
        ok: false,
        reason: 'QUOTA_EXCEEDED',
        remainingBytes: Math.max(0, session.quotaBytes - currentUsed),
        quotaBytes: session.quotaBytes,
      };
    }

    const globalUsed = Array.from(this.files.values()).reduce((sum, f) => sum + f.sizeBytes, 0);
    if (globalUsed + params.sizeBytes > params.globalMaxBytes) {
      return {
        ok: false,
        reason: 'GLOBAL_STORAGE_FULL',
        globalRemainingBytes: Math.max(0, params.globalMaxBytes - globalUsed),
      };
    }

    const file: StoredVaultFile = {
      id: params.fileId,
      sessionId: session.id,
      objectKey: params.objectKey,
      fileName: params.fileName,
      mimeType: params.mimeType,
      sizeBytes: params.sizeBytes,
      status: 'uploading',
      uploadedBy: params.uploadedBy,
      createdAt: params.now,
      expiresAt: session.expiresAt,
    };
    this.files.set(file.id, file);
    session.usedBytes = currentUsed + params.sizeBytes;

    return {
      ok: true,
      data: {
        file: { ...file },
        usedBytes: session.usedBytes,
        quotaBytes: session.quotaBytes,
        reclaimedObjectKeys,
      },
    };
  }

  async markFileReady(params: { code: string; fileId: string; verifiedSizeBytes: number }) {
    const session = Array.from(this.sessions.values()).find((s) => s.code === params.code);
    if (!session) return null;
    const file = this.files.get(params.fileId);
    if (!file || file.sessionId !== session.id) return null;
    file.status = 'ready';
    file.sizeBytes = params.verifiedSizeBytes;
    session.usedBytes = Array.from(this.files.values())
      .filter((f) => f.sessionId === session.id)
      .reduce((sum, f) => sum + f.sizeBytes, 0);
    return { ...file };
  }

  async findFileByCodeAndId(code: string, fileId: string) {
    const session = Array.from(this.sessions.values()).find((s) => s.code === code);
    if (!session) return null;
    const file = this.files.get(fileId);
    if (!file || file.sessionId !== session.id) return null;
    return { session: { ...session }, file: { ...file } };
  }

  async deleteFile(code: string, fileId: string) {
    const session = Array.from(this.sessions.values()).find((s) => s.code === code);
    if (!session) return null;
    const file = this.files.get(fileId);
    if (!file || file.sessionId !== session.id) return null;
    this.files.delete(fileId);
    session.usedBytes = Array.from(this.files.values())
      .filter((f) => f.sessionId === session.id)
      .reduce((sum, f) => sum + f.sizeBytes, 0);
    return { deletedObjectKey: file.objectKey, sessionId: session.id };
  }

  async getGlobalUsedBytes(): Promise<number> {
    return Array.from(this.files.values()).reduce((sum, f) => sum + f.sizeBytes, 0);
  }

  async deleteSessionById(sessionId: string): Promise<string[]> {
    const keys: string[] = [];
    for (const [fid, f] of this.files.entries()) {
      if (f.sessionId === sessionId) {
        keys.push(f.objectKey);
        this.files.delete(fid);
      }
    }
    this.sessions.delete(sessionId);
    return keys;
  }

  async purgeExpired(now: Date, staleUploadBefore: Date) {
    const deletedObjectKeys: string[] = [];
    let expiredSessionCount = 0;
    for (const [sid, s] of this.sessions.entries()) {
      if (s.expiresAt.getTime() <= now.getTime()) {
        expiredSessionCount += 1;
        deletedObjectKeys.push(...(await this.deleteSessionById(sid)));
      }
    }
    let reclaimedUploadCount = 0;
    for (const [fid, f] of this.files.entries()) {
      if (f.status === 'uploading' && f.createdAt.getTime() < staleUploadBefore.getTime()) {
        reclaimedUploadCount += 1;
        deletedObjectKeys.push(f.objectKey);
        this.files.delete(fid);
      }
    }
    return { deletedObjectKeys, expiredSessionCount, reclaimedUploadCount };
  }
}

class FakeR2Storage implements ObjectStorageClient {
  public readonly objects = new Map<string, number>();
  public readonly deletedKeys: string[] = [];
  public readonly multipartUploads = new Map<string, { key: string; expectedBytes: number }>();
  public readonly abortedUploads: string[] = [];

  async createPresignedUploadUrl(params: {
    objectKey: string;
    contentLength: number;
  }): Promise<string> {
    return `https://r2.test/put/${encodeURIComponent(params.objectKey)}?len=${params.contentLength}`;
  }

  async createMultipartUpload(params: { objectKey: string }): Promise<string> {
    const id = `mp-${this.multipartUploads.size + 1}`;
    this.multipartUploads.set(id, { key: params.objectKey, expectedBytes: 0 });
    return id;
  }

  async createPresignedPartUrl(params: {
    objectKey: string;
    uploadId: string;
    partNumber: number;
    contentLength: number;
  }): Promise<string> {
    const mp = this.multipartUploads.get(params.uploadId);
    if (mp) mp.expectedBytes += params.contentLength;
    return `https://r2.test/part/${encodeURIComponent(params.objectKey)}/${params.partNumber}`;
  }

  async completeMultipartUpload(params: { objectKey: string; uploadId: string }): Promise<void> {
    const mp = this.multipartUploads.get(params.uploadId);
    if (!mp) throw new Error('Unknown multipart upload');
    this.objects.set(params.objectKey, mp.expectedBytes);
    this.multipartUploads.delete(params.uploadId);
  }

  async abortMultipartUpload(params: { uploadId: string }): Promise<void> {
    this.abortedUploads.push(params.uploadId);
    this.multipartUploads.delete(params.uploadId);
  }

  async headObject(objectKey: string) {
    const size = this.objects.get(objectKey);
    if (size === undefined) return { exists: false, contentLength: 0 };
    return { exists: true, contentLength: size };
  }

  async createPresignedDownloadUrl(params: { objectKey: string }): Promise<string> {
    return `https://r2.test/get/${encodeURIComponent(params.objectKey)}`;
  }

  async deleteObjects(objectKeys: string[]): Promise<void> {
    for (const key of objectKeys) {
      this.objects.delete(key);
      this.deletedKeys.push(key);
    }
  }
}

test('enforces strict 500 MB per-session quota and releases quota on file delete', async () => {
  const repo = new InMemoryVaultRepo();
  const r2 = new FakeR2Storage();
  const svc = new VaultService(repo, r2);

  const created = await svc.createSession('Laptop Kerja');
  assert.equal(created.session.quotaBytes, DEFAULT_VAULT_QUOTA_BYTES);
  assert.equal(created.session.remainingBytes, DEFAULT_VAULT_QUOTA_BYTES);

  const mb300 = 300 * 1024 * 1024;
  const mb200 = 200 * 1024 * 1024;

  const up1 = await svc.requestUpload(created.session.code, {
    fileName: 'video-1.mp4',
    mimeType: 'video/mp4',
    sizeBytes: mb300,
    uploadedBy: 'HP Android',
  });
  assert.equal(up1.remainingBytes, mb200);

  // Simulate direct browser PUT to Cloudflare R2
  const key1 = `vault/${created.session.code}/${up1.fileId}/video-1.mp4`;
  r2.objects.set(key1, mb300);
  const afterComplete1 = await svc.completeUpload(created.session.code, up1.fileId);
  assert.equal(afterComplete1.files.length, 1);
  assert.equal(afterComplete1.files[0].status, 'ready');

  // 200 MB + 1 byte must be rejected with 413 QUOTA_EXCEEDED
  await assert.rejects(
    () =>
      svc.requestUpload(created.session.code, {
        fileName: 'too-big.zip',
        sizeBytes: mb200 + 1,
      }),
    (err: unknown) =>
      err instanceof VaultServiceError && err.code === 'QUOTA_EXCEEDED' && err.statusCode === 413,
  );

  // Deleting file 1 removes object from R2 and restores full 500 MB quota
  const afterDel = await svc.deleteFile(created.session.code, up1.fileId);
  assert.equal(afterDel.files.length, 0);
  assert.equal(afterDel.remainingBytes, DEFAULT_VAULT_QUOTA_BYTES);
  assert.ok(r2.deletedKeys.includes(key1));
});

test('expires session automatically after 24 hours and purges R2 objects', async () => {
  const repo = new InMemoryVaultRepo();
  const r2 = new FakeR2Storage();
  const svc = new VaultService(repo, r2, { retentionHours: 24 });

  const t0 = new Date('2026-12-19T00:00:00.000Z');
  const created = await svc.createSession('Laptop', t0);
  const up = await svc.requestUpload(
    created.session.code,
    { fileName: 'dokumen.pdf', sizeBytes: 1024 },
    t0,
  );
  const key = `vault/${created.session.code}/${up.fileId}/dokumen.pdf`;
  r2.objects.set(key, 1024);
  await svc.completeUpload(created.session.code, up.fileId, t0);

  // 23h 59m later -> still downloadable
  const tBefore = new Date(t0.getTime() + 23 * 60 * 60 * 1000 + 59 * 60 * 1000);
  const dl = await svc.getDownloadUrl(created.session.code, up.fileId, tBefore);
  assert.match(dl.downloadUrl, /^https:\/\/r2\.test\/get\//);

  // 24h + 1s later -> automatically expired & R2 object deleted
  const tAfter = new Date(t0.getTime() + 24 * 60 * 60 * 1000 + 1000);
  await assert.rejects(
    () => svc.getSession(created.session.code, tAfter),
    (err: unknown) => err instanceof VaultServiceError && err.code === 'SESSION_EXPIRED',
  );
  assert.ok(r2.deletedKeys.includes(key));
});

test('verifies ownerSecret before allowing full session deletion', async () => {
  const repo = new InMemoryVaultRepo();
  const r2 = new FakeR2Storage();
  const svc = new VaultService(repo, r2);

  const created = await svc.createSession('Laptop');

  await assert.rejects(
    () => svc.deleteSession(created.session.code, 'wrong-secret'),
    (err: unknown) => err instanceof VaultServiceError && err.code === 'UNAUTHORIZED',
  );

  await svc.deleteSession(created.session.code, created.ownerSecret);
  await assert.rejects(
    () => svc.getSession(created.session.code),
    (err: unknown) => err instanceof VaultServiceError && err.code === 'SESSION_NOT_FOUND',
  );
});

test('enforces global storage hard cap across multiple sessions to stay inside R2 10 GB free tier', async () => {
  const repo = new InMemoryVaultRepo();
  const r2 = new FakeR2Storage();
  const mb500 = 500 * 1024 * 1024;
  // Simulate a 900 MB global ceiling across multiple users
  const svc = new VaultService(repo, r2, {
    quotaBytes: mb500,
    globalMaxBytes: 900 * 1024 * 1024,
  });

  const s1 = await svc.createSession('User A');
  const s2 = await svc.createSession('User B');

  const up1 = await svc.requestUpload(s1.session.code, {
    fileName: 'a.zip',
    sizeBytes: mb500,
  });
  r2.objects.set(`vault/${s1.session.code}/${up1.fileId}/a.zip`, mb500);
  await svc.completeUpload(s1.session.code, up1.fileId);

  // User B tries to upload 450 MB (within their 500 MB session quota, but 500 + 450 > 900 MB global cap!)
  await assert.rejects(
    () =>
      svc.requestUpload(s2.session.code, {
        fileName: 'b.zip',
        sizeBytes: 450 * 1024 * 1024,
      }),
    (err: unknown) =>
      err instanceof VaultServiceError &&
      err.code === 'GLOBAL_STORAGE_FULL' &&
      err.statusCode === 507,
  );

  // Once User A deletes their session, User B can upload freely
  await svc.deleteSession(s1.session.code, s1.ownerSecret);
  const up2 = await svc.requestUpload(s2.session.code, {
    fileName: 'b.zip',
    sizeBytes: 450 * 1024 * 1024,
  });
  assert.ok(up2.uploadUrl.startsWith('https://r2.test/put/'));
});

test('supports parallel multipart upload creation, completion, and abort cleanup', async () => {
  const repo = new InMemoryVaultRepo();
  const r2 = new FakeR2Storage();
  const svc = new VaultService(repo, r2);

  const created = await svc.createSession('Laptop');
  const size20Mb = 20 * 1024 * 1024;
  const mp = await svc.requestMultipartUpload(created.session.code, {
    fileName: 'clip-4k.mp4',
    mimeType: 'video/mp4',
    sizeBytes: size20Mb,
  });

  // 20 MiB / 8 MiB partSize = 3 parts (8 + 8 + 4 MiB)
  assert.equal(mp.parts.length, 3);
  assert.equal(mp.parts[0].sizeBytes, 8 * 1024 * 1024);
  assert.equal(mp.parts[2].sizeBytes, 4 * 1024 * 1024);

  const completed = await svc.completeMultipartUpload(
    created.session.code,
    mp.fileId,
    mp.uploadId,
    mp.parts.map((p) => ({ partNumber: p.partNumber, etag: `"etag-${p.partNumber}"` })),
  );
  assert.equal(completed.files.length, 1);
  assert.equal(completed.usedBytes, size20Mb);

  // Aborting another multipart upload frees quota and calls AbortMultipartUpload on R2
  const mp2 = await svc.requestMultipartUpload(created.session.code, {
    fileName: 'cancelled.mp4',
    sizeBytes: size20Mb,
  });
  const afterAbort = await svc.abortMultipartUpload(created.session.code, mp2.fileId, mp2.uploadId);
  assert.ok(r2.abortedUploads.includes(mp2.uploadId));
  assert.equal(afterAbort.usedBytes, size20Mb);
});

test('allows short vault lifetimes, validates receipt targets and honors server retention', async () => {
  const svc = new VaultService(new InMemoryVaultRepo(), new FakeR2Storage(), { retentionHours: 6 });
  const now = new Date();
  const result = await svc.createSession('HP', now, { hours: 0.25 });
  assert.equal(Date.parse(result.session.expiresAt) - now.getTime(), 900000);
  assert.equal(result.session.deleteAfter, 0);
  for (const invalid of [
    { hours: 24 },
    { hours: -1 },
    { hours: 0 },
    { deleteAfter: -1 },
    { deleteAfter: 0.5 },
    { deleteAfter: 33 },
  ])
    await assert.rejects(svc.createSession('HP', now, invalid), VaultServiceError);
  await assert.rejects(svc.confirmSaved(result.session.code, 'file', ''), VaultServiceError);
});
