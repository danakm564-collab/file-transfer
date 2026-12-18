import { Router, type Request, type Response } from 'express';
import { VaultService, VaultServiceError } from './vaultService.js';

export function createVaultRouter(getVaultService: () => VaultService | null): Router {
  const router = Router();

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
  router.post('/sessions', async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const deviceName =
        typeof req.body?.deviceName === 'string' ? req.body.deviceName : undefined;
      const result = await svc.createSession(deviceName);
      res.status(201).json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Fetch existing Cloud Vault session + files + remaining quota
  router.get('/sessions/:code', async (req: Request, res: Response) => {
    const svc = requireService(res);
    if (!svc) return;
    try {
      const summary = await svc.getSession(String(req.params.code ?? ''));
      res.json(summary);
    } catch (err) {
      handleError(res, err);
    }
  });

  // Reserve quota (<= 500 MB) and return direct Cloudflare R2 Presigned PUT URL
  router.post('/sessions/:code/uploads', async (req: Request, res: Response) => {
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
  router.get('/sessions/:code/files/:fileId/download', async (req: Request, res: Response) => {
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
  });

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
