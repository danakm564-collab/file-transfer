import crypto from 'node:crypto';
import type {
  CompletedPartInput,
  CreateVaultSessionResponse,
  MultipartPartPresign,
  PresignDownloadResponse,
  PresignMultipartResponse,
  PresignUploadResponse,
  VaultFileRecord,
  VaultSessionSummary,
} from '../../shared/types.js';
import type { ObjectStorageClient } from './r2Storage.js';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const STALE_UPLOAD_MS = 25 * 60 * 1000; // Reclaim abandoned uploads after 25 minutes
const UPLOAD_URL_EXPIRES_SEC = 15 * 60; // 15 minutes for single PUT
const MULTIPART_URL_EXPIRES_SEC = 30 * 60; // 30 minutes for large multipart uploads
const MULTIPART_PART_SIZE_BYTES = 8 * 1024 * 1024; // 8 MiB per part (>= 5 MiB S3 minimum)
const DOWNLOAD_URL_EXPIRES_SEC = 5 * 60; // 5 minutes per download link

export const DEFAULT_VAULT_QUOTA_BYTES = 500 * 1024 * 1024; // 500 MiB per session
export const DEFAULT_VAULT_GLOBAL_MAX_BYTES = 9_500_000_000; // 9.5 GB decimal — safety buffer under Cloudflare R2 10 GB free tier
export const DEFAULT_VAULT_RETENTION_HOURS = 24;

export interface StoredVaultSession {
  deleteAfter?: number;
  id: string;
  code: string;
  ownerSecretHash: string;
  deviceName: string;
  quotaBytes: number;
  usedBytes: number;
  createdAt: Date;
  expiresAt: Date;
}

export interface StoredVaultFile {
  id: string;
  sessionId: string;
  objectKey: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'uploading' | 'ready';
  uploadedBy: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface ReserveUploadResult {
  file: StoredVaultFile;
  usedBytes: number;
  quotaBytes: number;
  reclaimedObjectKeys: string[];
}

export interface VaultRepository {
  createSession(params: {
    deleteAfter?: number;
    id: string;
    code: string;
    ownerSecretHash: string;
    deviceName: string;
    quotaBytes: number;
    expiresAt: Date;
  }): Promise<StoredVaultSession>;
  findSessionWithFilesByCode(code: string): Promise<{
    session: StoredVaultSession;
    files: StoredVaultFile[];
  } | null>;
  reserveFileUpload(params: {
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
  >;
  getGlobalUsedBytes(): Promise<number>;
  markFileReady(params: {
    code: string;
    fileId: string;
    verifiedSizeBytes: number;
  }): Promise<StoredVaultFile | null>;
  findFileByCodeAndId(
    code: string,
    fileId: string,
  ): Promise<{
    session: StoredVaultSession;
    file: StoredVaultFile;
  } | null>;
  deleteFile(
    code: string,
    fileId: string,
    receiver?: string,
  ): Promise<{
    deletedObjectKey: string;
    sessionId: string;
  } | null>;
  deleteSessionById(sessionId: string): Promise<string[]>;
  purgeExpired(
    now: Date,
    staleUploadBefore: Date,
  ): Promise<{
    deletedObjectKeys: string[];
    expiredSessionCount: number;
    reclaimedUploadCount: number;
  }>;
}

export class VaultServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code:
      | 'INVALID_INPUT'
      | 'SESSION_NOT_FOUND'
      | 'SESSION_EXPIRED'
      | 'QUOTA_EXCEEDED'
      | 'GLOBAL_STORAGE_FULL'
      | 'FILE_NOT_FOUND'
      | 'UPLOAD_INCOMPLETE'
      | 'UNAUTHORIZED',
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export function normalizeVaultCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, CODE_LENGTH);
}

export function sanitizeVaultFileName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\\/]+/g, '_')
    .trim();
  return cleaned.slice(0, 220) || 'file-tanpa-nama';
}

export function sanitizeDeviceLabel(raw?: string): string {
  const cleaned = (raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 48);
  return cleaned || 'Perangkat';
}

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface VaultServiceOptions {
  quotaBytes?: number;
  globalMaxBytes?: number;
  retentionHours?: number;
}

export class VaultService {
  public readonly quotaBytes: number;
  public readonly globalMaxBytes: number;
  public readonly retentionHours: number;

  constructor(
    private readonly repo: VaultRepository,
    private readonly storage: ObjectStorageClient,
    options: VaultServiceOptions = {},
  ) {
    this.quotaBytes = options.quotaBytes ?? DEFAULT_VAULT_QUOTA_BYTES;
    this.globalMaxBytes = options.globalMaxBytes ?? DEFAULT_VAULT_GLOBAL_MAX_BYTES;
    this.retentionHours = options.retentionHours ?? DEFAULT_VAULT_RETENTION_HOURS;
  }

  public async getGlobalUsedBytes(): Promise<number> {
    return this.repo.getGlobalUsedBytes();
  }

  public async createSession(
    deviceName?: string,
    now = new Date(),
    options: { hours?: number; deleteAfter?: number } = {},
  ): Promise<CreateVaultSessionResponse> {
    const ownerSecret = crypto.randomBytes(24).toString('hex');
    const ownerSecretHash = hashSecret(ownerSecret);
    const { hours = this.retentionHours, deleteAfter = 0 } = options;
    if (
      (hours !== this.retentionHours && ![0.25, 1, 6, 24].includes(hours)) ||
      hours > this.retentionHours ||
      !Number.isInteger(deleteAfter) ||
      deleteAfter < 0 ||
      deleteAfter > 32
    ) {
      throw new VaultServiceError(
        400,
        'INVALID_INPUT',
        'Masa simpan atau jumlah penerima tidak valid.',
      );
    }
    const expiresAt = new Date(now.getTime() + hours * 60 * 60 * 1000);
    const safeName = sanitizeDeviceLabel(deviceName);

    for (let attempt = 0; attempt < 10; attempt++) {
      const id = crypto.randomUUID();
      const code = this.generateCode();
      try {
        const session = await this.repo.createSession({
          id,
          code,
          ownerSecretHash,
          deleteAfter,
          deviceName: safeName,
          quotaBytes: this.quotaBytes,
          expiresAt,
        });
        return {
          session: this.toSummary(session, []),
          ownerSecret,
        };
      } catch (err: unknown) {
        // Retry on Postgres unique code collision (23505)
        if ((err as { code?: string })?.code === '23505') {
          continue;
        }
        throw err;
      }
    }

    throw new Error('Gagal membuat kode ruang penyimpanan unik.');
  }

  public async getSession(rawCode: string, now = new Date()): Promise<VaultSessionSummary> {
    const code = normalizeVaultCode(rawCode);
    if (code.length < CODE_LENGTH) {
      throw new VaultServiceError(
        400,
        'INVALID_INPUT',
        'Kode ruang harus terdiri dari 6 karakter.',
      );
    }

    const found = await this.repo.findSessionWithFilesByCode(code);
    if (!found) {
      throw new VaultServiceError(
        404,
        'SESSION_NOT_FOUND',
        'Ruang penyimpanan tidak ditemukan atau sudah dihapus.',
      );
    }

    if (found.session.expiresAt.getTime() <= now.getTime()) {
      const keys = await this.repo.deleteSessionById(found.session.id);
      await this.safeDeleteObjects(keys);
      throw new VaultServiceError(
        410,
        'SESSION_EXPIRED',
        'Ruang penyimpanan sudah melewati batas 24 jam dan otomatis dihapus.',
      );
    }

    const readyFiles = found.files.filter((f) => f.status === 'ready');
    return this.toSummary(found.session, readyFiles);
  }

  public async requestUpload(
    rawCode: string,
    input: {
      fileName: string;
      mimeType?: string;
      sizeBytes: number;
      uploadedBy?: string;
    },
    now = new Date(),
  ): Promise<PresignUploadResponse> {
    const code = normalizeVaultCode(rawCode);
    if (code.length < CODE_LENGTH) {
      throw new VaultServiceError(400, 'INVALID_INPUT', 'Kode ruang tidak valid.');
    }

    const sizeBytes = Math.floor(Number(input.sizeBytes));
    if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
      throw new VaultServiceError(400, 'INVALID_INPUT', 'Ukuran file tidak valid.');
    }

    if (sizeBytes > this.quotaBytes) {
      throw new VaultServiceError(
        413,
        'QUOTA_EXCEEDED',
        `Ukuran file (${formatMb(sizeBytes)}) melebihi batas kuota ruang ${formatMb(this.quotaBytes)}.`,
        { quotaBytes: this.quotaBytes, remainingBytes: this.quotaBytes },
      );
    }

    const fileId = crypto.randomUUID();
    const safeName = sanitizeVaultFileName(input.fileName);
    const mimeType =
      typeof input.mimeType === 'string' && input.mimeType.trim().length > 0
        ? input.mimeType.trim().slice(0, 150)
        : 'application/octet-stream';
    const uploadedBy = sanitizeDeviceLabel(input.uploadedBy);
    const objectKey = `vault/${code}/${fileId}/${safeName}`;
    const staleBefore = new Date(now.getTime() - STALE_UPLOAD_MS);

    const reserved = await this.repo.reserveFileUpload({
      code,
      fileId,
      objectKey,
      fileName: safeName,
      mimeType,
      sizeBytes,
      uploadedBy,
      staleBefore,
      now,
      globalMaxBytes: this.globalMaxBytes,
    });

    if (!reserved.ok) {
      if (reserved.reason === 'NOT_FOUND') {
        throw new VaultServiceError(404, 'SESSION_NOT_FOUND', 'Ruang penyimpanan tidak ditemukan.');
      }
      if (reserved.reason === 'EXPIRED') {
        throw new VaultServiceError(
          410,
          'SESSION_EXPIRED',
          'Ruang penyimpanan sudah kedaluwarsa (24 jam).',
        );
      }
      if (reserved.reason === 'GLOBAL_STORAGE_FULL') {
        throw new VaultServiceError(
          507,
          'GLOBAL_STORAGE_FULL',
          'Kapasitas Cloud Sementara sedang penuh (batas aman gratis 10 GB tercapai). Gunakan mode P2P 4 Jalur atau coba beberapa saat lagi.',
          {
            globalMaxBytes: this.globalMaxBytes,
            globalRemainingBytes: reserved.globalRemainingBytes ?? 0,
          },
        );
      }
      const remaining = reserved.remainingBytes ?? 0;
      throw new VaultServiceError(
        413,
        'QUOTA_EXCEEDED',
        `Kuota 500 MB tidak cukup. Sisa ruang tersedia: ${formatMb(remaining)}.`,
        {
          quotaBytes: reserved.quotaBytes ?? this.quotaBytes,
          remainingBytes: remaining,
        },
      );
    }

    // Best-effort cleanup of stale abandoned objects in R2
    if (reserved.data.reclaimedObjectKeys.length > 0) {
      void this.safeDeleteObjects(reserved.data.reclaimedObjectKeys);
    }

    const uploadUrl = await this.storage.createPresignedUploadUrl({
      objectKey,
      contentType: mimeType,
      contentLength: sizeBytes,
      expiresInSeconds: UPLOAD_URL_EXPIRES_SEC,
    });

    return {
      fileId,
      uploadUrl,
      expiresInSeconds: UPLOAD_URL_EXPIRES_SEC,
      usedBytes: reserved.data.usedBytes,
      remainingBytes: Math.max(0, reserved.data.quotaBytes - reserved.data.usedBytes),
    };
  }

  public async requestMultipartUpload(
    rawCode: string,
    input: {
      fileName: string;
      mimeType?: string;
      sizeBytes: number;
      uploadedBy?: string;
    },
    now = new Date(),
  ): Promise<PresignMultipartResponse> {
    const code = normalizeVaultCode(rawCode);
    if (code.length < CODE_LENGTH) {
      throw new VaultServiceError(400, 'INVALID_INPUT', 'Kode ruang tidak valid.');
    }

    const sizeBytes = Math.floor(Number(input.sizeBytes));
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      throw new VaultServiceError(400, 'INVALID_INPUT', 'Ukuran file tidak valid untuk multipart.');
    }

    if (sizeBytes > this.quotaBytes) {
      throw new VaultServiceError(
        413,
        'QUOTA_EXCEEDED',
        `Ukuran file (${formatMb(sizeBytes)}) melebihi batas kuota ruang ${formatMb(this.quotaBytes)}.`,
        { quotaBytes: this.quotaBytes, remainingBytes: this.quotaBytes },
      );
    }

    const fileId = crypto.randomUUID();
    const safeName = sanitizeVaultFileName(input.fileName);
    const mimeType =
      typeof input.mimeType === 'string' && input.mimeType.trim().length > 0
        ? input.mimeType.trim().slice(0, 150)
        : 'application/octet-stream';
    const uploadedBy = sanitizeDeviceLabel(input.uploadedBy);
    const objectKey = `vault/${code}/${fileId}/${safeName}`;
    const staleBefore = new Date(now.getTime() - STALE_UPLOAD_MS);

    const reserved = await this.repo.reserveFileUpload({
      code,
      fileId,
      objectKey,
      fileName: safeName,
      mimeType,
      sizeBytes,
      uploadedBy,
      staleBefore,
      now,
      globalMaxBytes: this.globalMaxBytes,
    });

    if (!reserved.ok) {
      if (reserved.reason === 'NOT_FOUND') {
        throw new VaultServiceError(404, 'SESSION_NOT_FOUND', 'Ruang penyimpanan tidak ditemukan.');
      }
      if (reserved.reason === 'EXPIRED') {
        throw new VaultServiceError(
          410,
          'SESSION_EXPIRED',
          'Ruang penyimpanan sudah kedaluwarsa (24 jam).',
        );
      }
      if (reserved.reason === 'GLOBAL_STORAGE_FULL') {
        throw new VaultServiceError(
          507,
          'GLOBAL_STORAGE_FULL',
          'Kapasitas Cloud Sementara sedang penuh (batas aman gratis 10 GB tercapai). Gunakan mode P2P 4 Jalur atau coba beberapa saat lagi.',
          {
            globalMaxBytes: this.globalMaxBytes,
            globalRemainingBytes: reserved.globalRemainingBytes ?? 0,
          },
        );
      }
      const remaining = reserved.remainingBytes ?? 0;
      throw new VaultServiceError(
        413,
        'QUOTA_EXCEEDED',
        `Kuota 500 MB tidak cukup. Sisa ruang tersedia: ${formatMb(remaining)}.`,
        {
          quotaBytes: reserved.quotaBytes ?? this.quotaBytes,
          remainingBytes: remaining,
        },
      );
    }

    if (reserved.data.reclaimedObjectKeys.length > 0) {
      void this.safeDeleteObjects(reserved.data.reclaimedObjectKeys);
    }

    let uploadId: string;
    try {
      uploadId = await this.storage.createMultipartUpload({
        objectKey,
        contentType: mimeType,
      });
    } catch (err) {
      await this.repo.deleteFile(code, fileId);
      throw err;
    }

    const totalParts = Math.ceil(sizeBytes / MULTIPART_PART_SIZE_BYTES);
    const parts: MultipartPartPresign[] = [];
    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      const start = (partNumber - 1) * MULTIPART_PART_SIZE_BYTES;
      const partLen = Math.min(MULTIPART_PART_SIZE_BYTES, sizeBytes - start);
      const uploadUrl = await this.storage.createPresignedPartUrl({
        objectKey,
        uploadId,
        partNumber,
        contentLength: partLen,
        expiresInSeconds: MULTIPART_URL_EXPIRES_SEC,
      });
      parts.push({ partNumber, uploadUrl, sizeBytes: partLen });
    }

    return {
      fileId,
      uploadId,
      partSize: MULTIPART_PART_SIZE_BYTES,
      expiresInSeconds: MULTIPART_URL_EXPIRES_SEC,
      parts,
      usedBytes: reserved.data.usedBytes,
      remainingBytes: Math.max(0, reserved.data.quotaBytes - reserved.data.usedBytes),
    };
  }

  public async completeMultipartUpload(
    rawCode: string,
    fileId: string,
    uploadId: string,
    parts: CompletedPartInput[],
    now = new Date(),
  ): Promise<VaultSessionSummary> {
    const code = normalizeVaultCode(rawCode);
    const found = await this.repo.findFileByCodeAndId(code, fileId);
    if (!found) {
      throw new VaultServiceError(404, 'FILE_NOT_FOUND', 'Data upload multipart tidak ditemukan.');
    }

    if (found.session.expiresAt.getTime() <= now.getTime()) {
      await this.storage.abortMultipartUpload({ objectKey: found.file.objectKey, uploadId });
      const keys = await this.repo.deleteSessionById(found.session.id);
      await this.safeDeleteObjects(keys);
      throw new VaultServiceError(410, 'SESSION_EXPIRED', 'Ruang penyimpanan sudah kedaluwarsa.');
    }

    if (!uploadId || !Array.isArray(parts) || parts.length === 0) {
      throw new VaultServiceError(
        400,
        'INVALID_INPUT',
        'Daftar bagian upload multipart tidak lengkap.',
      );
    }

    await this.storage.completeMultipartUpload({
      objectKey: found.file.objectKey,
      uploadId,
      parts,
    });

    return this.completeUpload(code, fileId, now);
  }

  public async abortMultipartUpload(
    rawCode: string,
    fileId: string,
    uploadId: string,
    now = new Date(),
  ): Promise<VaultSessionSummary> {
    const code = normalizeVaultCode(rawCode);
    const found = await this.repo.findFileByCodeAndId(code, fileId);
    if (found && uploadId) {
      await this.storage.abortMultipartUpload({
        objectKey: found.file.objectKey,
        uploadId,
      });
    }
    const removed = await this.repo.deleteFile(code, fileId);
    if (removed) {
      await this.safeDeleteObjects([removed.deletedObjectKey]);
    }
    return this.getSession(code, now);
  }

  public async completeUpload(
    rawCode: string,
    fileId: string,
    now = new Date(),
  ): Promise<VaultSessionSummary> {
    const code = normalizeVaultCode(rawCode);
    const found = await this.repo.findFileByCodeAndId(code, fileId);
    if (!found) {
      throw new VaultServiceError(404, 'FILE_NOT_FOUND', 'Data upload tidak ditemukan.');
    }

    if (found.session.expiresAt.getTime() <= now.getTime()) {
      const keys = await this.repo.deleteSessionById(found.session.id);
      await this.safeDeleteObjects(keys);
      throw new VaultServiceError(410, 'SESSION_EXPIRED', 'Ruang penyimpanan sudah kedaluwarsa.');
    }

    // Verify object actually landed in Cloudflare R2 and matches reserved byte size
    const head = await this.storage.headObject(found.file.objectKey);
    if (!head.exists) {
      await this.repo.deleteFile(code, fileId);
      throw new VaultServiceError(
        400,
        'UPLOAD_INCOMPLETE',
        'File belum selesai terunggah ke Cloudflare R2.',
      );
    }

    if (head.contentLength > found.file.sizeBytes) {
      // Defensive guard: reject tampered larger payload
      await this.safeDeleteObjects([found.file.objectKey]);
      await this.repo.deleteFile(code, fileId);
      throw new VaultServiceError(
        413,
        'QUOTA_EXCEEDED',
        'Ukuran file yang diunggah melebihi ukuran yang dipesan.',
      );
    }

    await this.repo.markFileReady({
      code,
      fileId,
      verifiedSizeBytes: head.contentLength,
    });

    return this.getSession(code, now);
  }

  public async getDownloadUrl(
    rawCode: string,
    fileId: string,
    now = new Date(),
  ): Promise<PresignDownloadResponse> {
    const code = normalizeVaultCode(rawCode);
    const found = await this.repo.findFileByCodeAndId(code, fileId);
    if (!found || found.file.status !== 'ready') {
      throw new VaultServiceError(
        404,
        'FILE_NOT_FOUND',
        'File tidak ditemukan atau belum selesai diunggah.',
      );
    }

    if (found.session.expiresAt.getTime() <= now.getTime()) {
      const keys = await this.repo.deleteSessionById(found.session.id);
      await this.safeDeleteObjects(keys);
      throw new VaultServiceError(410, 'SESSION_EXPIRED', 'Ruang penyimpanan sudah kedaluwarsa.');
    }

    const expiresInSeconds = Math.min(
      DOWNLOAD_URL_EXPIRES_SEC,
      Math.max(1, Math.floor((found.session.expiresAt.getTime() - now.getTime()) / 1000)),
    );
    const downloadUrl = await this.storage.createPresignedDownloadUrl({
      objectKey: found.file.objectKey,
      fileName: found.file.fileName,
      expiresInSeconds,
    });

    return {
      downloadUrl,
      fileName: found.file.fileName,
      sizeBytes: found.file.sizeBytes,
      expiresInSeconds,
    };
  }

  public async confirmSaved(rawCode: string, fileId: string, receiver: unknown) {
    if (typeof receiver !== 'string' || !/^[a-f0-9-]{36}$/i.test(receiver)) {
      throw new VaultServiceError(400, 'INVALID_INPUT', 'Konfirmasi perangkat tidak valid.');
    }
    const code = normalizeVaultCode(rawCode);
    const removed = await this.repo.deleteFile(code, fileId, hashSecret(receiver));
    if (removed) await this.safeDeleteObjects([removed.deletedObjectKey]);
    return this.getSession(code);
  }

  public async deleteFile(
    rawCode: string,
    fileId: string,
    now = new Date(),
  ): Promise<VaultSessionSummary> {
    const code = normalizeVaultCode(rawCode);
    const removed = await this.repo.deleteFile(code, fileId);
    if (!removed) {
      throw new VaultServiceError(404, 'FILE_NOT_FOUND', 'File tidak ditemukan.');
    }

    await this.safeDeleteObjects([removed.deletedObjectKey]);
    return this.getSession(code, now);
  }

  public async deleteSession(rawCode: string, ownerSecret?: string): Promise<void> {
    const code = normalizeVaultCode(rawCode);
    const found = await this.repo.findSessionWithFilesByCode(code);
    if (!found) {
      return;
    }

    if (!ownerSecret) {
      throw new VaultServiceError(
        403,
        'UNAUTHORIZED',
        'Hanya pembuat ruang yang dapat menghapus seluruh ruang penyimpanan.',
      );
    }

    const expected = Buffer.from(found.session.ownerSecretHash, 'utf8');
    const provided = Buffer.from(hashSecret(ownerSecret), 'utf8');
    if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
      throw new VaultServiceError(
        403,
        'UNAUTHORIZED',
        'Token pemilik tidak valid untuk menghapus ruang ini.',
      );
    }

    const objectKeys = await this.repo.deleteSessionById(found.session.id);
    await this.safeDeleteObjects(objectKeys);
  }

  public async cleanupExpired(now = new Date()): Promise<{
    expiredSessionCount: number;
    reclaimedUploadCount: number;
    deletedObjectCount: number;
  }> {
    const staleUploadBefore = new Date(now.getTime() - STALE_UPLOAD_MS);
    const res = await this.repo.purgeExpired(now, staleUploadBefore);
    await this.safeDeleteObjects(res.deletedObjectKeys);
    return {
      expiredSessionCount: res.expiredSessionCount,
      reclaimedUploadCount: res.reclaimedUploadCount,
      deletedObjectCount: res.deletedObjectKeys.length,
    };
  }

  private toSummary(session: StoredVaultSession, files: StoredVaultFile[]): VaultSessionSummary {
    const mappedFiles: VaultFileRecord[] = files.map((f) => ({
      id: f.id,
      fileName: f.fileName,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      status: f.status,
      uploadedBy: f.uploadedBy,
      createdAt: f.createdAt.toISOString(),
      expiresAt: f.expiresAt.toISOString(),
    }));

    const usedBytes = Math.max(0, session.usedBytes);
    return {
      code: session.code,
      deleteAfter: session.deleteAfter ?? 0,
      deviceName: session.deviceName,
      quotaBytes: session.quotaBytes,
      usedBytes,
      remainingBytes: Math.max(0, session.quotaBytes - usedBytes),
      createdAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      files: mappedFiles,
    };
  }

  private generateCode(): string {
    const bytes = crypto.randomBytes(CODE_LENGTH);
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    return code;
  }

  private async safeDeleteObjects(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    try {
      await this.storage.deleteObjects(keys);
    } catch (err) {
      console.warn('[vault] Gagal menghapus sebagian objek di Cloudflare R2:', err);
    }
  }
}
