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
import { ConnectionCoordinator } from './connectionCoordinator.js';
import { SessionManager } from './sessionManager.js';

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
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
      ],
    },
  ];

  // Optional TURN relay without storing any files on backend
  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }

  return servers;
}

function getLanIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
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
    ? rawCors.split(',').map((o) => o.trim()).filter(Boolean)
    : true;
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '16kb' }));

const sessionManager = new SessionManager();

app.get('/api/health', (_req, res) => {
  const stats = sessionManager.getStats();
  res.json({
    status: 'ok',
    storage: 'ephemeral-memory-only',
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

server.listen(PORT, HOST, () => {
  const lanIps = getLanIpv4Addresses();
  console.log(`\n[Private Share] Signaling backend aktif di http://localhost:${PORT}`);
  if (lanIps.length > 0) {
    console.log(`[Private Share] Alamat LAN Wi-Fi terdeteksi: ${lanIps.map((ip) => `http://${ip}:${PORT}`).join(', ')}`);
  }
  console.log('[Private Share] Penyimpanan file: TIDAK ADA (hanya koordinasi sesi di memori).\n');
});

function shutdown() {
  coordinator.dispose();
  wss.close(() => {
    server.close(() => process.exit(0));
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
