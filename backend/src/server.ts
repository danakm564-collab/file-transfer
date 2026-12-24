import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import type {
  AppConfigResponse,
  IceServerConfig,
  NetworkInfoResponse,
} from '../../shared/types.js';
import { releaseInfo } from '../../shared/releaseInfo.mjs';
import { ConnectionCoordinator } from './connectionCoordinator.js';
import { runSchemaMigration } from './db/migrate.js';
import { PostgresVaultRepository } from './db/postgresVaultRepo.js';
import { CloudflareR2Storage, readR2ConfigFromEnv } from './r2Storage.js';
import { SessionManager } from './sessionManager.js';
import { createVaultRouter } from './vaultRoutes.js';
import { createVaultReadiness } from './vaultReadiness.js';
import {
  DEFAULT_VAULT_GLOBAL_MAX_BYTES,
  DEFAULT_VAULT_QUOTA_BYTES,
  DEFAULT_VAULT_RETENTION_HOURS,
  VaultService,
} from './vaultService.js';

const RELEASE_INFO = releaseInfo(process.env.RENDER_GIT_COMMIT);

const PORT = Number(process.env.PORT ?? 3001);
const FRONTEND_PORT = Number(process.env.FRONTEND_PORT ?? 5173);
const HOST = process.env.HOST ?? '0.0.0.0';
const IS_PRODUCTION =
  process.env.NODE_ENV === 'production' || fileURLToPath(import.meta.url).endsWith('.js');

function buildIceServers(): IceServerConfig[] {
  // Allow full override via ICE_SERVERS_JSON env var
  if (process.env.ICE_SERVERS_JSON) {
    try {
      const parsed = JSON.parse(process.env.ICE_SERVERS_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as IceServerConfig[];
      }
    } catch (err) {
      console.warn('[config] Gagal membaca ICE_SERVERS_JSON, memakai default STUN:', err);
    }
  }

  const servers: IceServerConfig[] = [
    {
      urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
    },
  ];

  // Optional TURN relay without storing any files on backend
  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL.split(',')
        .map((u) => u.trim())
        .filter(Boolean),
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }

  return servers;
}

function getLanIpv4Addresses(): string[] {
  let interfaces: ReturnType<typeof os.networkInterfaces>;
  try {
    interfaces = os.networkInterfaces();
  } catch {
    return [];
  }
  const candidates: Array<{ ip: string; score: number }> = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const isVirtual = /vethernet|wsl|virtualbox|vmware|hyper-v|docker|tailscale|zerotier/i.test(
      name,
    );
    const isWifiOrEth = /wi-?fi|wlan|wireless|ethernet|en0|eth0/i.test(name);

    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      // Skip APIPA link-local addresses (169.254.x.x)
      if (info.address.startsWith('169.254.')) continue;

      let score = 20;
      if (info.address.startsWith('192.168.')) score -= 10;
      else if (info.address.startsWith('10.')) score -= 6;
      if (isWifiOrEth && !isVirtual) score -= 8;
      if (isVirtual) score += 20;

      candidates.push({ ip: info.address, score });
    }
  }

  return candidates.sort((a, b) => a.score - b.score).map((c) => c.ip);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const rawCors = process.env.CORS_ORIGIN?.trim();
const allowedOrigins =
  rawCors && rawCors !== '*'
    ? rawCors
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean)
    : true;
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '16kb' }));

const sessionManager = new SessionManager();

const VAULT_QUOTA_BYTES =
  Number(process.env.VAULT_QUOTA_MB) > 0
    ? Math.floor(Number(process.env.VAULT_QUOTA_MB) * 1024 * 1024)
    : DEFAULT_VAULT_QUOTA_BYTES;
// Decimal MB (1,000,000 bytes) matching Cloudflare R2 billing; default 9,500 MB (9.5 GB) leaves 500 MB safety buffer under 10 GB free cap
const VAULT_GLOBAL_MAX_BYTES =
  Number(process.env.VAULT_GLOBAL_MAX_MB) > 0
    ? Math.floor(Number(process.env.VAULT_GLOBAL_MAX_MB) * 1_000_000)
    : DEFAULT_VAULT_GLOBAL_MAX_BYTES;
const VAULT_RETENTION_HOURS =
  Number(process.env.VAULT_RETENTION_HOURS) > 0
    ? Number(process.env.VAULT_RETENTION_HOURS)
    : DEFAULT_VAULT_RETENTION_HOURS;

let vaultRepo: PostgresVaultRepository | null = null;
let vaultStorage: CloudflareR2Storage | null = null;
let vaultService: VaultService | null = null;
let vaultCleanupTimer: NodeJS.Timeout | null = null;

async function initCloudVault(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const r2Config = readR2ConfigFromEnv();

  if (!databaseUrl || !r2Config) {
    console.log(
      '[Private Share] Cloud Vault (Neon + R2) belum aktif — isi DATABASE_URL dan kredensial R2_* untuk mengaktifkan mode 500 MB / 24 jam.',
    );
    return;
  }

  try {
    // Per Neon best practices, prefer direct/unpooled connection for idempotent schema setup
    const migrationUrl = process.env.DATABASE_URL_UNPOOLED?.trim() || databaseUrl;
    await runSchemaMigration(migrationUrl);

    vaultRepo = new PostgresVaultRepository(databaseUrl);
    vaultStorage = new CloudflareR2Storage(r2Config);
    vaultService = new VaultService(vaultRepo, vaultStorage, {
      quotaBytes: VAULT_QUOTA_BYTES,
      globalMaxBytes: VAULT_GLOBAL_MAX_BYTES,
      retentionHours: VAULT_RETENTION_HOURS,
    });

    console.log(
      `[Private Share] Cloud Vault aktif: Neon Postgres + Cloudflare R2 (${Math.round(
        VAULT_QUOTA_BYTES / (1024 * 1024),
      )} MB/sesi, batas global ${(VAULT_GLOBAL_MAX_BYTES / 1_000_000_000).toFixed(
        1,
      )} GB, kedaluwarsa ${VAULT_RETENTION_HOURS} jam).`,
    );

    // Run initial cleanup + periodic 10-minute expiration sweep
    void vaultService.cleanupExpired().catch((err) => {
      console.warn('[vault] Pembersihan awal gagal:', err);
    });
    vaultCleanupTimer = setInterval(
      () => {
        void vaultService?.cleanupExpired().catch((err) => {
          console.warn('[vault] Pembersihan berkala gagal:', err);
        });
      },
      10 * 60 * 1000,
    );
    vaultCleanupTimer.unref();
  } catch (err) {
    console.error('[Private Share] Gagal menginisialisasi Cloud Vault (Neon + R2):', err);
    vaultService = null;
  }
}

const getVaultReadiness = createVaultReadiness(() => {
  if (!vaultService || !vaultRepo || !vaultStorage) return null;
  const database = vaultRepo;
  const storage = vaultStorage;
  return {
    database: () => database.checkReadiness(),
    objectStorage: () => storage.checkReadiness(),
  };
});

// Bind the served response to the deployment's immutable SHA. Do not derive
// it from URL parameters or expose configuration/credentials. Cache-Control
// prevents stale API results from being reused across a rollout.
app.use(['/api/health', '/api/config', '/api/version', '/api/ready'], (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (RELEASE_INFO.releaseSha) res.set('X-Private-Share-Release', RELEASE_INFO.releaseSha);
  next();
});

app.use(
  '/api/vault',
  createVaultRouter(() => vaultService),
);

// An additive, non-secret endpoint: the SHA comes from Render, not the request.
// The release check deliberately fails if the platform did not supply it.
app.get('/api/version', (_req, res) => {
  res.json(RELEASE_INFO);
});

// Separate readiness from the existing Render health check: read-only,
// bounded, coalesced dependency checks; no uploads, deletes or migrations.
app.get('/api/ready', async (_req, res) => {
  const readiness = await getVaultReadiness();
  res.status(readiness.status === 'ready' ? 200 : 503).json(readiness);
});

app.get('/api/health', async (_req, res) => {
  const stats = sessionManager.getStats();
  let globalUsedBytes = 0;
  if (vaultService) {
    try {
      globalUsedBytes = await vaultService.getGlobalUsedBytes();
    } catch {
      // Ignore transient DB read error on health ping
    }
  }
  res.json({
    status: 'ok',
    p2pSignaling: 'ephemeral-memory-only',
    cloudVaultEnabled: Boolean(vaultService),
    cloudVaultQuotaMb: Math.round(VAULT_QUOTA_BYTES / (1024 * 1024)),
    cloudVaultGlobalMaxGb: Number((VAULT_GLOBAL_MAX_BYTES / 1_000_000_000).toFixed(2)),
    cloudVaultGlobalUsedMb: Number((globalUsedBytes / 1_000_000).toFixed(2)),
    cloudVaultRetentionHours: VAULT_RETENTION_HOURS,
    activeSessions: stats.activeSessions,
    connectedPeers: stats.connectedPeers,
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

app.get('/api/config', (_req, res) => {
  const response: AppConfigResponse = {
    iceServers: buildIceServers(),
    sessionTtlMs: sessionManager.waitingTtlMs,
    maxCodeLength: 6,
    cloudVault: {
      enabled: Boolean(vaultService),
      supportsRetention: true,
      quotaBytes: VAULT_QUOTA_BYTES,
      retentionHours: VAULT_RETENTION_HOURS,
    },
  };
  res.json(response);
});

app.get('/api/network-info', (req, res) => {
  const ips = getLanIpv4Addresses();
  const protocol = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const isProdBuild = IS_PRODUCTION && Boolean(findFrontendDistDir());
  const targetPort = isProdBuild ? PORT : FRONTEND_PORT;

  const lanUrls = ips.map((ip) => `${protocol}://${ip}:${targetPort}`);
  const response: NetworkInfoResponse = {
    lanUrls,
    wsPort: PORT,
    frontendPort: targetPort,
  };
  res.json(response);
});

function findFrontendDistDir(): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../frontend/dist'),
    path.resolve(currentDir, '../../../frontend/dist'),
    path.resolve(process.cwd(), 'frontend/dist'),
    path.resolve(process.cwd(), '../frontend/dist'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

// Serve built frontend statically in production mode
const frontendDist = findFrontendDistDir();
if (frontendDist && IS_PRODUCTION) {
  app.use(express.static(frontendDist));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 64 * 1024,
});

const coordinator = new ConnectionCoordinator(wss, sessionManager);

void initCloudVault();

server.listen(PORT, HOST, () => {
  const lanIps = getLanIpv4Addresses();
  console.log(`\n[Private Share] Signaling backend aktif di http://localhost:${PORT}`);
  if (lanIps.length > 0) {
    console.log(
      `[Private Share] Alamat LAN Wi-Fi terdeteksi: ${lanIps.map((ip) => `http://${ip}:${PORT}`).join(', ')}`,
    );
  }
  console.log('[Private Share] Mode Hybrid siap: P2P WebRTC 4 jalur + Cloud Vault (Neon & R2).\n');
});

function shutdown() {
  coordinator.dispose();
  if (vaultCleanupTimer) clearInterval(vaultCleanupTimer);
  void vaultRepo?.close();
  wss.close(() => {
    server.close(() => process.exit(0));
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
