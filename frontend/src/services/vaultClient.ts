import type {
  CreateVaultSessionResponse,
  PresignDownloadResponse,
  PresignUploadResponse,
  VaultSessionSummary,
} from '../../../shared/types';
import { buildApiUrl } from './connection';

const ACTIVE_VAULT_STORAGE_KEY = 'private-share:active-vault';

export interface PersistedVaultRef {
  code: string;
  ownerSecret?: string;
  expiresAt: string;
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
): Promise<CreateVaultSessionResponse> {
  const res = await fetch(buildApiUrl('/api/vault/sessions'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName }),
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
  const res = await fetch(
    buildApiUrl(`/api/vault/sessions/${encodeURIComponent(code)}/uploads`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return parseApiResponse<PresignUploadResponse>(res);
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

export async function deleteVaultFile(
  code: string,
  fileId: string,
): Promise<VaultSessionSummary> {
  const res = await fetch(
    buildApiUrl(
      `/api/vault/sessions/${encodeURIComponent(code)}/files/${encodeURIComponent(fileId)}`,
    ),
    { method: 'DELETE' },
  );
  return parseApiResponse<VaultSessionSummary>(res);
}

export async function deleteVaultSession(
  code: string,
  ownerSecret: string,
): Promise<void> {
  const res = await fetch(buildApiUrl(`/api/vault/sessions/${encodeURIComponent(code)}`), {
    method: 'DELETE',
    headers: { 'x-owner-secret': ownerSecret },
  });
  await parseApiResponse<void>(res);
}

export interface DirectUploadHandle {
  promise: Promise<void>;
  abort: () => void;
}

/**
 * Streams file directly from browser to Cloudflare R2 via Presigned PUT URL
 * with live byte progress, speed (MB/s), ETA, and instant cancellation.
 */
export function uploadDirectlyToR2(
  uploadUrl: string,
  file: File,
  onProgress: (info: {
    loadedBytes: number;
    totalBytes: number;
    progress: number;
    speedBytesPerSec: number;
    etaSeconds: number | null;
  }) => void,
): DirectUploadHandle {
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

export function formatRemainingHours(expiresAtIso: string): string {
  const diffMs = Math.max(0, new Date(expiresAtIso).getTime() - Date.now());
  const totalMins = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours <= 0) return `${mins} mnt`;
  return mins > 0 ? `${hours}j ${mins}m` : `${hours} jam`;
}
