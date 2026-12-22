import { Router, type NextFunction, type Request, type Response } from 'express';
import { VaultService, VaultServiceError } from './vaultService.js';

function createIpRateLimiter(maxRequests: number, windowMs: number, message: string) {
  const buckets = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const existing = buckets.get(key) ?? [];
    const recent = existing.filter((ts) => now - ts < windowMs);

    if (recent.length >= maxRequests) {
      buckets.set(key, recent);
      res.status(429).json({ code: 'RATE_LIMITED', message });
      return;
    }

    recent.push(now);
    buckets.set(key, recent);

    // Opportunistic prune so memory stays tiny
    if (buckets.size > 2000) {
      for (const [k, list] of buckets.entries()) {
        if (list.every((ts) => now - ts >= windowMs)) {
          buckets.delete(k);
        }
      }
    }

    next();
  };
}

export function createVaultRouter(getVaultService: () => VaultService | null): Router {
  const router = Router();

  const limitCreate = createIpRateLimiter(
    8,
    60 * 60 * 1000,
    'Terlalu banyak ruang baru dibuat dari jaringan ini. Silakan tunggu sebentar.',
  );
  const limitUpload = createIpRateLimiter(
    40,
    15 * 60 * 1000,
    'Terlalu banyak permintaan upload dalam waktu singkat. Coba lagi beberapa menit lagi.',
  );
  const limitRead = createIpRateLimiter(
    120,
    5 * 60 * 1000,
    'Terlalu banyak permintaan. Mohon tunggu sebentar.',
  );

  const requireService = (res: Response): VaultService | null => {
    const svc = getVaultService();
    if (!svc) {
      res.status(503).json({
        code: 'VAULT_NOT_CONFIGURED',
        message:
          'Cloud Sementara (Cloudflare R2 + Neon) belum dikonfigurasi pada server. Isi DATABASE_URL dan kredensial R2 di environment server.',
      });
      return null;
    }
    return svc;
  };

  const handleError = (res: Response, err: unknown): void => {
    if (err instanceof VaultServiceError) {
      res.status(err.statusCode).json({
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      });
      return;
    }
    console.error('[vault] Unhandled error:', err);
    res.status(500).json({
      code: 'INTERNAL_ERROR',
      message: 'Terjadi kesalahan saat memproses penyimpanan sementara.',
    });
  };

  // Create new 500 MB / 24h Cloud Vault session
  router.post('/sessions', limitCreate, async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const deviceName = typeof req.body?.deviceName === 'string' ? req.body.deviceName : undefined;
      const result = await svc.createSession(deviceName, new Date(), {
        hours: req.body?.hours,
        deleteAfter: req.body?.deleteAfter,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Fetch existing Cloud Vault session + files + remaining quota
  router.get('/sessions/:code', limitRead, async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const summary = await svc.getSession(String(req.params.code ?? ''));
      res.json(summary);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Reserve quota (<= 500 MB per session & < 10 GB global free-tier cap) and return R2 Presigned PUT URL
  router.post('/sessions/:code/uploads', limitUpload, async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const { fileName, mimeType, sizeBytes, uploadedBy } = req.body ?? {};
      if (typeof fileName !== 'string' || typeof sizeBytes !== 'number') {
        res.status(400).json({
          code: 'INVALID_INPUT',
          message: 'Nama file dan ukuran file wajib diisi.',
        });
        return;
      }

      const result = await svc.requestUpload(String(req.params.code ?? ''), {
        fileName,
        mimeType: typeof mimeType === 'string' ? mimeType : undefined,
        sizeBytes,
        uploadedBy: typeof uploadedBy === 'string' ? uploadedBy : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Reserve quota & create 4-parallel S3 Multipart Upload presigned part URLs for large files (>16 MB)
  router.post(
    '/sessions/:code/uploads/multipart',
    limitUpload,
    async (req: Request, res: Response) => {
      const svc = requireService(res);
      if (!svc) return;
      try {
        const { fileName, mimeType, sizeBytes, uploadedBy } = req.body ?? {};
        if (typeof fileName !== 'string' || typeof sizeBytes !== 'number') {
          res.status(400).json({
            code: 'INVALID_INPUT',
            message: 'Nama file dan ukuran file wajib diisi.',
          });
          return;
        }

        const result = await svc.requestMultipartUpload(String(req.params.code ?? ''), {
          fileName,
          mimeType: typeof mimeType === 'string' ? mimeType : undefined,
          sizeBytes,
          uploadedBy: typeof uploadedBy === 'string' ? uploadedBy : undefined,
        });
        res.status(201).json(result);
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // Finalize S3 Multipart Upload on Cloudflare R2 and verify exact size
  router.post(
    '/sessions/:code/files/:fileId/complete-multipart',
    async (req: Request, res: Response) => {
      const svc = requireService(res);
      if (!svc) return;
      try {
        const { uploadId, parts } = req.body ?? {};
        if (typeof uploadId !== 'string' || !Array.isArray(parts)) {
          res.status(400).json({
            code: 'INVALID_INPUT',
            message: 'uploadId dan parts wajib diisi.',
          });
          return;
        }
        const summary = await svc.completeMultipartUpload(
          String(req.params.code ?? ''),
          String(req.params.fileId ?? ''),
          uploadId,
          parts,
        );
        res.json(summary);
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // Abort S3 Multipart Upload on Cloudflare R2 and release reserved quota
  router.post(
    '/sessions/:code/files/:fileId/abort-multipart',
    async (req: Request, res: Response) => {
      const svc = requireService(res);
      if (!svc) return;
      try {
        const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId : '';
        const summary = await svc.abortMultipartUpload(
          String(req.params.code ?? ''),
          String(req.params.fileId ?? ''),
          uploadId,
        );
        res.json(summary);
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // Verify uploaded file in R2 via HeadObject and mark ready
  router.post('/sessions/:code/files/:fileId/complete', async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const summary = await svc.completeUpload(
        String(req.params.code ?? ''),
        String(req.params.fileId ?? ''),
      );
      res.json(summary);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Generate direct Cloudflare R2 Presigned GET URL ($0 egress)
  router.get(
    '/sessions/:code/files/:fileId/download',
    limitRead,
    async (req: Request, res: Response) => {
      const svc = requireService(res);
      if (!svc) return;
      try {
        const result = await svc.getDownloadUrl(
          String(req.params.code ?? ''),
          String(req.params.fileId ?? ''),
        );
        res.json(result);
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  router.post(
    '/sessions/:code/files/:fileId/saved',
    limitRead,
    async (req: Request, res: Response) => {
      const svc = requireService(res);
      if (!svc) return;
      try {
        res.json(
          await svc.confirmSaved(
            String(req.params.code),
            String(req.params.fileId),
            req.body?.receiver,
          ),
        );
      } catch (err) {
        handleError(res, err);
      }
    },
  );

  // Delete single file from R2 and immediately release session quota
  router.delete('/sessions/:code/files/:fileId', async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const summary = await svc.deleteFile(
        String(req.params.code ?? ''),
        String(req.params.fileId ?? ''),
      );
      res.json(summary);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Delete entire session and all R2 files (requires owner secret)
  router.delete('/sessions/:code', async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const headerSecret = req.headers['x-owner-secret'];
      const ownerSecret =
        typeof headerSecret === 'string'
          ? headerSecret
          : typeof req.body?.ownerSecret === 'string'
            ? req.body.ownerSecret
            : undefined;
      await svc.deleteSession(String(req.params.code ?? ''), ownerSecret);
      res.status(204).end();
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
}
