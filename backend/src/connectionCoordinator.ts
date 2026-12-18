import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, type WebSocketServer } from 'ws';
import type {
  ClientSignalMessage,
  DeviceKind,
  ServerSignalMessage,
} from '../../shared/types.js';
import { SessionManager } from './sessionManager.js';

interface ManagedPeer {
  id: string;
  ws: WebSocket;
  clientKey: string;
  missedPongs: number;
}

const VALID_DEVICE_KINDS = new Set<DeviceKind>(['laptop', 'phone', 'tablet', 'unknown']);
const MAX_SIGNAL_BYTES = 64 * 1024; // 64 KiB max for SDP / ICE JSON frames
const MAX_MISSED_PONGS = 3; // Allow ~90-120s tolerance while mobile users pick files in gallery

export class ConnectionCoordinator {
  private readonly peers = new Map<string, ManagedPeer>();
  private readonly cleanupInterval: NodeJS.Timeout;
  private readonly heartbeatInterval: NodeJS.Timeout;

  constructor(
    private readonly wss: WebSocketServer,
    private readonly sessionManager: SessionManager,
  ) {
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));

    // Session Cleanup: purge expired sessions every 30 seconds
    this.cleanupInterval = setInterval(() => {
      const expired = this.sessionManager.cleanupExpiredSessions();
      for (const session of expired) {
        const notifyIds = [
          session.host.id,
          session.guest?.id,
          session.pendingGuest?.device.id,
        ].filter((id): id is string => Boolean(id));

        for (const peerId of notifyIds) {
          this.sendToPeer(peerId, {
            type: 'session-ended',
            reason: 'Sesi sementara telah kedaluwarsa dan dibersihkan otomatis.',
          });
        }
      }
    }, 30_000);
    this.cleanupInterval.unref();

    // Heartbeat: detect genuinely dead connections while tolerating mobile gallery backgrounding
    this.heartbeatInterval = setInterval(() => {
      for (const peer of this.peers.values()) {
        if (peer.missedPongs >= MAX_MISSED_PONGS) {
          peer.ws.terminate();
          continue;
        }
        peer.missedPongs += 1;
        if (peer.ws.readyState === WebSocket.OPEN) {
          peer.ws.ping();
        }
      }
    }, 30_000);
    this.heartbeatInterval.unref();
  }

  public dispose(): void {
    clearInterval(this.cleanupInterval);
    clearInterval(this.heartbeatInterval);
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const peerId = crypto.randomUUID();
    const clientKey = this.extractClientKey(req);

    const peer: ManagedPeer = {
      id: peerId,
      ws,
      clientKey,
      missedPongs: 0,
    };

    this.peers.set(peerId, peer);

    ws.on('pong', () => {
      peer.missedPongs = 0;
    });

    ws.on('message', (data, isBinary) => {
      peer.missedPongs = 0;

      if (isBinary) {
        this.send(ws, {
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Server signaling hanya menerima pesan koordinasi teks, bukan data file.',
        });
        return;
      }

      const raw = data.toString('utf8');
      if (Buffer.byteLength(raw, 'utf8') > MAX_SIGNAL_BYTES) {
        this.send(ws, {
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Ukuran pesan signaling melebihi batas.',
        });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.send(ws, {
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Format pesan JSON tidak valid.',
        });
        return;
      }

      if (!this.isValidClientMessage(parsed)) {
        this.send(ws, {
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Tipe atau struktur pesan signaling tidak dikenali.',
        });
        return;
      }

      this.routeMessage(peer, parsed);
    });

    ws.on('close', () => {
      this.handleDisconnect(peerId, 'Perangkat lawan menutup halaman atau terputus.');
    });

    ws.on('error', () => {
      this.handleDisconnect(peerId, 'Koneksi signaling perangkat lawan terputus.');
    });
  }

  private routeMessage(peer: ManagedPeer, msg: ClientSignalMessage): void {
    switch (msg.type) {
      case 'ping': {
        this.send(peer.ws, { type: 'pong' });
        return;
      }

      case 'create-session': {
        const kind = VALID_DEVICE_KINDS.has(msg.deviceKind) ? msg.deviceKind : 'unknown';
        const session = this.sessionManager.createSession(peer.id, msg.deviceName, kind);
        this.send(peer.ws, {
          type: 'session-created',
          code: session.code,
          joinToken: session.joinToken,
          expiresAt: session.expiresAt,
          self: session.host,
        });
        return;
      }

      case 'join-session': {
        const kind = VALID_DEVICE_KINDS.has(msg.deviceKind) ? msg.deviceKind : 'unknown';
        const result = this.sessionManager.requestJoin(
          peer.id,
          msg.code,
          msg.deviceName,
          kind,
          peer.clientKey,
          msg.joinToken,
        );

        if (!result.ok) {
          this.send(peer.ws, {
            type: 'error',
            code: result.code,
            message: result.message,
          });
          return;
        }

        this.send(peer.ws, {
          type: 'join-pending',
          code: result.session.code,
          verificationCode: result.pendingRequest.verificationCode,
          hostDevice: result.session.host,
          self: result.self,
        });

        this.sendToPeer(result.session.host.id, {
          type: 'peer-join-request',
          request: result.pendingRequest,
        });
        return;
      }

      case 'approve-peer': {
        const result = this.sessionManager.approvePendingPeer(peer.id, msg.peerId);
        if (!result.ok) {
          this.send(peer.ws, {
            type: 'error',
            code: result.code,
            message: result.message,
          });
          return;
        }

        // Host initiates WebRTC DataChannel & SDP Offer
        this.sendToPeer(result.host.id, {
          type: 'peer-approved',
          code: result.session.code,
          peer: result.guest,
          self: result.host,
          initiator: true,
          verificationCode: result.verificationCode,
        });

        // Guest responds to SDP Offer
        this.sendToPeer(result.guest.id, {
          type: 'peer-approved',
          code: result.session.code,
          peer: result.host,
          self: result.guest,
          initiator: false,
          verificationCode: result.verificationCode,
        });
        return;
      }

      case 'reject-peer': {
        const result = this.sessionManager.rejectPendingPeer(peer.id, msg.peerId);
        if (!result.ok || !result.rejectedPeerId) {
          this.send(peer.ws, {
            type: 'error',
            code: 'PEER_UNAVAILABLE',
            message: 'Tidak ada permintaan perangkat yang dapat ditolak.',
          });
          return;
        }

        this.sendToPeer(result.rejectedPeerId, {
          type: 'peer-rejected',
          reason: msg.reason?.slice(0, 120) || 'Permintaan koneksi ditolak oleh pembuat sesi.',
        });
        return;
      }

      case 'webrtc-offer': {
        const partnerId = this.sessionManager.getPartnerPeerId(peer.id);
        if (!partnerId) {
          this.send(peer.ws, {
            type: 'error',
            code: 'PEER_UNAVAILABLE',
            message: 'Perangkat lawan belum terhubung atau sesi belum disetujui.',
          });
          return;
        }
        this.sendToPeer(partnerId, {
          type: 'webrtc-offer',
          sdp: msg.sdp,
          laneId: msg.laneId,
        });
        return;
      }

      case 'webrtc-answer': {
        const partnerId = this.sessionManager.getPartnerPeerId(peer.id);
        if (!partnerId) {
          this.send(peer.ws, {
            type: 'error',
            code: 'PEER_UNAVAILABLE',
            message: 'Perangkat lawan belum terhubung atau sesi belum disetujui.',
          });
          return;
        }
        this.sendToPeer(partnerId, {
          type: 'webrtc-answer',
          sdp: msg.sdp,
          laneId: msg.laneId,
        });
        return;
      }

      case 'webrtc-ice-candidate': {
        const partnerId = this.sessionManager.getPartnerPeerId(peer.id);
        if (!partnerId) return;
        this.sendToPeer(partnerId, {
          type: 'webrtc-ice-candidate',
          candidate: msg.candidate,
          laneId: msg.laneId,
        });
        return;
      }

      case 'end-session': {
        const { notifyPeerIds, pendingGuestCancelledForHostId } =
          this.sessionManager.removePeer(peer.id);

        if (pendingGuestCancelledForHostId) {
          this.sendToPeer(pendingGuestCancelledForHostId, {
            type: 'peer-disconnected',
            reason: 'Perangkat yang meminta bergabung membatalkan permintaan.',
          });
        }

        for (const otherId of notifyPeerIds) {
          this.sendToPeer(otherId, {
            type: 'session-ended',
            reason: 'Sesi diakhiri oleh perangkat lawan.',
          });
        }

        this.send(peer.ws, {
          type: 'session-ended',
          reason: 'Sesi ditutup dan data sesi sementara telah dibersihkan.',
        });
        return;
      }
    }
  }

  private handleDisconnect(peerId: string, reason: string): void {
    const existed = this.peers.delete(peerId);
    if (!existed) return;

    const { notifyPeerIds, pendingGuestCancelledForHostId } =
      this.sessionManager.removePeer(peerId);

    if (pendingGuestCancelledForHostId) {
      this.sendToPeer(pendingGuestCancelledForHostId, {
        type: 'peer-disconnected',
        reason: 'Perangkat yang meminta bergabung terputus sebelum disetujui.',
      });
    }

    for (const otherId of notifyPeerIds) {
      this.sendToPeer(otherId, {
        type: 'peer-disconnected',
        reason,
      });
    }
  }

  private sendToPeer(peerId: string, payload: ServerSignalMessage): void {
    const target = this.peers.get(peerId);
    if (!target) return;
    this.send(target.ws, payload);
  }

  private send(ws: WebSocket, payload: ServerSignalMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private extractClientKey(req: IncomingMessage): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    return req.socket.remoteAddress ?? 'unknown';
  }

  private isValidClientMessage(data: unknown): data is ClientSignalMessage {
    if (typeof data !== 'object' || data === null) return false;
    const msg = data as Record<string, unknown>;
    if (typeof msg.type !== 'string') return false;

    switch (msg.type) {
      case 'ping':
      case 'end-session':
        return true;
      case 'create-session':
        return typeof msg.deviceName === 'string' && typeof msg.deviceKind === 'string';
      case 'join-session':
        return (
          typeof msg.code === 'string' &&
          typeof msg.deviceName === 'string' &&
          typeof msg.deviceKind === 'string' &&
          (msg.joinToken === undefined || typeof msg.joinToken === 'string')
        );
      case 'approve-peer':
        return typeof msg.peerId === 'string';
      case 'reject-peer':
        return (
          typeof msg.peerId === 'string' &&
          (msg.reason === undefined || typeof msg.reason === 'string')
        );
      case 'webrtc-offer':
      case 'webrtc-answer':
        return (
          typeof msg.sdp === 'object' &&
          msg.sdp !== null &&
          typeof (msg.sdp as Record<string, unknown>).type === 'string' &&
          this.isValidLaneId(msg.laneId)
        );
      case 'webrtc-ice-candidate':
        return (
          typeof msg.candidate === 'object' &&
          msg.candidate !== null &&
          this.isValidLaneId(msg.laneId)
        );
      default:
        return false;
    }
  }

  private isValidLaneId(laneId: unknown): boolean {
    return (
      laneId === undefined ||
      (typeof laneId === 'number' && Number.isInteger(laneId) && laneId >= 0 && laneId < 8)
    );
  }
}
