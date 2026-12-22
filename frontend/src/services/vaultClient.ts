import type {
  CompletedPartInput,
  CreateVaultSessionResponse,
  MultipartPartPresign,
  PresignDownloadResponse,
  PresignMultipartResponse,
  PresignUploadResponse,
  VaultSessionSummary,
} from '../../../shared/types';
import { buildApiUrl } from './connection';

export const MULTIPART_THRESHOLD_BYTES = 16 * 1024 * 1024; // Files > 16 MiB use 4-parallel S3 Multipart Upload
const MULTIPART_CONCURRENCY = 4;

const ACTIVE_VAULT_STORAGE_KEY = 'private-share:active-vault';
const DOWNLOADED_VAULT_PREFIX = 'private-share:vault-downloaded:';

export interface PersistedVaultRef {
  code: string;
  ownerSecret?: string;
  expiresAt: string;
}

export function loadDownloadedVaultFileIds(code: string): string[] {
  try {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return [];
    const raw = window.localStorage.getItem(`${DOWNLOADED_VAULT_PREFIX}${normalized}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return [];
  }
}

export function saveDownloadedVaultFileIds(code: string, ids: Iterable<string>): void {
  try {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return;
    const unique = Array.from(new Set(ids)).filter((id) => typeof id === 'string' && id.length > 0);
    if (unique.length === 0) {
      window.localStorage.removeItem(`${DOWNLOADED_VAULT_PREFIX}${normalized}`);
    } else {
      window.localStorage.setItem(
        `${DOWNLOADED_VAULT_PREFIX}${normalized}`,
        JSON.stringify(unique),
      );
    }
  } catch {
    // Ignore storage restrictions
  }
}

export function clearDownloadedVaultFileIds(code: string): void {
  try {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return;
    window.localStorage.removeItem(`${DOWNLOADED_VAULT_PREFIX}${normalized}`);
  } catch {
    // Ignore
  }
}

export class VaultApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function parseApiResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) {
    return undefined as T;
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    const errObj = (body ?? {}) as { code?: string; message?: string };
    throw new VaultApiError(
      res.status,
      errObj.code || 'REQUEST_FAILED',
      errObj.message || `Permintaan gagal (HTTP ${res.status}).`,
    );
  }

  return body as T;
}

export function saveActiveVault(ref: PersistedVaultRef): void {
  try {
    window.localStorage.setItem(ACTIVE_VAULT_STORAGE_KEY, JSON.stringify(ref));
  } catch {
    // Ignore storage restrictions
  }
}

export function loadActiveVault(): PersistedVaultRef | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_VAULT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedVaultRef>;
    if (!parsed.code || !parsed.expiresAt) return null;
    if (new Date(parsed.expiresAt).getTime() <= Date.now()) {
      clearActiveVault();
      return null;
    }
    return {
      code: parsed.code,
      ownerSecret: parsed.ownerSecret,
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function clearActiveVault(): void {
  try {
    window.localStorage.removeItem(ACTIVE_VAULT_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export async function createVaultSession(
  deviceName: string,
  hours: number,
  deleteAfter: number,
): Promise<CreateVaultSessionResponse> {
  const res = await fetch(buildApiUrl('/api/vault/sessions'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName, hours, deleteAfter }),
  });
  return parseApiResponse<CreateVaultSessionResponse>(res);
}

export async function fetchVaultSession(code: string): Promise<VaultSessionSummary> {
  const res = await fetch(buildApiUrl(`/api/vault/sessions/${encodeURIComponent(code)}`));
  return parseApiResponse<VaultSessionSummary>(res);
}

export async function requestVaultUpload(
  code: string,
  input: {
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedBy: string;
  },
): Promise<PresignUploadResponse> {
  const res = await fetch(buildApiUrl(`/api/vault/sessions/${encodeURIComponent(code)}/uploads`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseApiResponse<PresignUploadResponse>(res);
}

export async function requestVaultMultipartUpload(
  code: string,
  input: {
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedBy: string;
  },
): Promise<PresignMultipartResponse> {
  const res = await fetch(
    buildApiUrl(`/api/vault/sessions/${encodeURIComponent(code)}/uploads/multipart`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return parseApiResponse<PresignMultipartResponse>(res);
}

export async function completeVaultMultipartUpload(
  code: string,
  fileId: string,
  uploadId: string,
  parts: CompletedPartInput[],
): Promise<VaultSessionSummary> {
  const res = await fetch(
    buildApiUrl(
      `/api/vault/sessions/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}/complete-multipart`,
    ),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId, parts }),
    },
  );
  return parseApiResponse<VaultSessionSummary>(res);
}

export async function abortVaultMultipartUpload(
  code: string,
  fileId: string,
  uploadId: string,
): Promise<VaultSessionSummary> {
  const res = await fetch(
    buildApiUrl(
      `/api/vault/sessions/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}/abort-multipart`,
    ),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    },
  );
  return parseApiResponse<VaultSessionSummary>(res);
}

export async function completeVaultUpload(
  code: string,
  fileId: string,
): Promise<VaultSessionSummary> {
  const res = await fetch(
    buildApiUrl(
      `/api/vault/sessions/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}/complete`,
    ),
    { method: 'POST' },
  );
  return parseApiResponse<VaultSessionSummary>(res);
}

export async function fetchVaultDownloadUrl(
  code: string,
  fileId: string,
): Promise<PresignDownloadResponse> {
  const res = await fetch(
    buildApiUrl(
      `/api/vault/sessions/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}/download`,
    ),
  );
  return parseApiResponse<PresignDownloadResponse>(res);
}

export async function deleteVaultFile(code: string, fileId: string): Promise<VaultSessionSummary> {
  const res = await fetch(
    buildApiUrl(
      `/api/vault/sessions/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}`,
    ),
    { method: 'DELETE' },
  );
  return parseApiResponse<VaultSessionSummary>(res);
}

export async function deleteVaultSession(code: string, ownerSecret: string): Promise<void> {
  const res = await fetch(buildApiUrl(`/api/vault/sessions/${encodeURIComponent(code)}`), {
    method: 'DELETE',
    headers: { 'x-owner-secret': ownerSecret },
  });
  await parseApiResponse<void>(res);
}

export interface UploadProgressInfo {
  loadedBytes: number;
  totalBytes: number;
  progress: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
}

export interface DirectUploadHandle<T = void> {
  promise: Promise<T>;
  abort: () => void;
}

/**
 * Streams a single file directly to Cloudflare R2 via Presigned PUT URL.
 */
export function uploadDirectlyToR2(
  uploadUrl: string,
  file: File,
  onProgress: (info: UploadProgressInfo) => void,
): DirectUploadHandle<void> {
  const xhr = new XMLHttpRequest();
  let aborted = false;

  const promise = new Promise<void>((resolve, reject) => {
    const startedAt = performance.now();
    let lastSampleAt = startedAt;
    let lastSampleBytes = 0;
    let smoothedSpeed = 0;

    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : file.size;
      const loaded = Math.min(total, event.loaded);
      const now = performance.now();
      const windowMs = now - lastSampleAt;

      if (windowMs >= 250) {
        const instant = ((loaded - lastSampleBytes) / windowMs) * 1000;
        smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.6 + instant * 0.4 : instant;
        lastSampleAt = now;
        lastSampleBytes = loaded;
      } else if (smoothedSpeed === 0 && loaded > 0) {
        smoothedSpeed = loaded / Math.max(0.05, (now - startedAt) / 1000);
      }

      const remaining = Math.max(0, total - loaded);
      onProgress({
        loadedBytes: loaded,
        totalBytes: total,
        progress: total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 100,
        speedBytesPerSec: smoothedSpeed,
        etaSeconds: smoothedSpeed > 0 ? remaining / smoothedSpeed : null,
      });
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Upload ke Cloudflare R2 gagal (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(
        new Error(
          'Gagal mengunggah langsung ke Cloudflare R2. Pastikan aturan CORS bucket R2 sudah mengizinkan metode PUT dari domain ini.',
        ),
      );
    };

    xhr.onabort = () => {
      aborted = true;
      reject(new Error('ABORTED'));
    };

    xhr.send(file);
  });

  return {
    promise,
    abort: () => {
      if (!aborted) {
        xhr.abort();
      }
    },
  };
}

/**
 * Uploads large files (>16 MiB) across 4 parallel Cloudflare R2 UploadPart streams
 * with per-part retry, live aggregated throughput, and instant multi-stream abort.
 */
export function uploadMultipartToR2(
  file: File,
  partSize: number,
  parts: MultipartPartPresign[],
  onProgress: (info: UploadProgressInfo) => void,
): DirectUploadHandle<CompletedPartInput[]> {
  let aborted = false;
  const activeXhrs = new Set<XMLHttpRequest>();
  const partLoaded = new Float64Array(parts.length);
  const completedParts: CompletedPartInput[] = [];

  const startedAt = performance.now();
  let lastSampleAt = startedAt;
  let lastSampleBytes = 0;
  let smoothedSpeed = 0;
  let lastEmitAt = 0;

  const emitProgress = (force = false) => {
    const now = performance.now();
    if (!force && now - lastEmitAt < 80) return;
    lastEmitAt = now;

    let loaded = 0;
    for (let i = 0; i < partLoaded.length; i++) {
      loaded += partLoaded[i];
    }
    loaded = Math.min(file.size, loaded);

    const windowMs = now - lastSampleAt;
    if (windowMs >= 250) {
      const instant = ((loaded - lastSampleBytes) / windowMs) * 1000;
      smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.6 + instant * 0.4 : instant;
      lastSampleAt = now;
      lastSampleBytes = loaded;
    } else if (smoothedSpeed === 0 && loaded > 0) {
      smoothedSpeed = loaded / Math.max(0.05, (now - startedAt) / 1000);
    }

    const remaining = Math.max(0, file.size - loaded);
    onProgress({
      loadedBytes: loaded,
      totalBytes: file.size,
      progress: file.size > 0 ? Math.min(99, Math.round((loaded / file.size) * 100)) : 100,
      speedBytesPerSec: smoothedSpeed,
      etaSeconds: smoothedSpeed > 0 ? remaining / smoothedSpeed : null,
    });
  };

  const uploadSinglePart = (part: MultipartPartPresign, idx: number): Promise<CompletedPartInput> =>
    new Promise((resolve, reject) => {
      if (aborted) {
        reject(new Error('ABORTED'));
        return;
      }

      const start = (part.partNumber - 1) * partSize;
      const end = Math.min(file.size, start + partSize);
      // Empty MIME string prevents sending unsigned Content-Type headers on UploadPart
      const blob = file.slice(start, end, '');

      const xhr = new XMLHttpRequest();
      activeXhrs.add(xhr);

      xhr.open('PUT', part.uploadUrl, true);
      xhr.upload.onprogress = (ev) => {
        partLoaded[idx] = Math.min(part.sizeBytes, ev.loaded);
        emitProgress(false);
      };

      xhr.onload = () => {
        activeXhrs.delete(xhr);
        if (xhr.status >= 200 && xhr.status < 300) {
          partLoaded[idx] = part.sizeBytes;
          emitProgress(true);
          const etag = xhr.getResponseHeader('ETag');
          if (!etag) {
            reject(
              new Error(
                'Header ETag tidak terlihat dari Cloudflare R2. Pastikan ExposeHeaders: ["ETag"] aktif di CORS Policy R2.',
              ),
            );
            return;
          }
          resolve({ partNumber: part.partNumber, etag });
        } else {
          reject(new Error(`Upload bagian ${part.partNumber} gagal (HTTP ${xhr.status}).`));
        }
      };

      xhr.onerror = () => {
        activeXhrs.delete(xhr);
        reject(new Error(`Jaringan terputus saat mengunggah bagian ${part.partNumber}.`));
      };

      xhr.onabort = () => {
        activeXhrs.delete(xhr);
        reject(new Error('ABORTED'));
      };

      xhr.send(blob);
    });

  const promise = (async () => {
    let cursor = 0;
    const workerCount = Math.min(MULTIPART_CONCURRENCY, parts.length);

    const worker = async () => {
      while (!aborted) {
        const idx = cursor++;
        if (idx >= parts.length) return;
        const part = parts[idx];

        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          if (aborted) throw new Error('ABORTED');
          try {
            const done = await uploadSinglePart(part, idx);
            completedParts.push(done);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            partLoaded[idx] = 0;
            if (aborted || (err instanceof Error && err.message === 'ABORTED')) {
              throw new Error('ABORTED');
            }
          }
        }
        if (lastErr) throw lastErr;
      }
    };

    try {
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      return completedParts.sort((a, b) => a.partNumber - b.partNumber);
    } catch (err) {
      aborted = true;
      for (const xhr of activeXhrs) {
        xhr.abort();
      }
      activeXhrs.clear();
      throw err;
    }
  })();

  return {
    promise,
    abort: () => {
      if (aborted) return;
      aborted = true;
      for (const xhr of activeXhrs) {
        xhr.abort();
      }
      activeXhrs.clear();
    },
  };
}

export function formatRemainingHours(expiresAtIso: string): string {
  const diffMs = Math.max(0, new Date(expiresAtIso).getTime() - Date.now());
  const totalMins = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours <= 0) return `${mins} mnt`;
  return mins > 0 ? `${hours}j ${mins}m` : `${hours} jam`;
}

export async function confirmSaved(code: string, fileId: string) {
  const key = 'private-share:receipt:' + code;
  const receiver = localStorage.getItem(key) || crypto.randomUUID();
  localStorage.setItem(key, receiver);
  const res = await fetch(
    buildApiUrl(
      '/api/vault/sessions/' +
        encodeURIComponent(code) +
        '/files/' +
        encodeURIComponent(fileId) +
        '/saved',
    ),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiver }),
    },
  );
  return parseApiResponse<VaultSessionSummary>(res);
}
