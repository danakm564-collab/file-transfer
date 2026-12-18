import crypto from 'node:crypto';
import type { DeviceInfo, DeviceKind, PendingPeerRequest } from '../../shared/types.js';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

export interface SessionRecord {
  code: string;
  joinToken: string;
  createdAt: number;
  expiresAt: number;
  host: DeviceInfo;
  guest: DeviceInfo | null;
  pendingGuest: {
    device: DeviceInfo;
    verificationCode: string;
    usedQrToken: boolean;
    requestedAt: number;
  } | null;
  verificationCode: string | null;
  locked: boolean;
}

export interface SessionManagerOptions {
  waitingTtlMs?: number;
  activeTtlMs?: number;
  maxJoinFailuresPerWindow?: number;
  rateLimitWindowMs?: number;
}

export type JoinResult =
  | {
      ok: true;
      session: SessionRecord;
      pendingRequest: PendingPeerRequest;
      self: DeviceInfo;
    }
  | {
      ok: false;
      code: 'SESSION_NOT_FOUND' | 'SESSION_FULL' | 'SESSION_EXPIRED' | 'RATE_LIMITED';
      message: string;
    };

export type ApprovalResult =
  | {
      ok: true;
      session: SessionRecord;
      host: DeviceInfo;
      guest: DeviceInfo;
      verificationCode: string;
    }
  | {
      ok: false;
      code: 'UNAUTHORIZED' | 'SESSION_NOT_FOUND' | 'PEER_UNAVAILABLE';
      message: string;
    };

export class SessionManager {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly peerToCode = new Map<string, string>();
  private readonly joinFailures = new Map<string, number[]>();

  public readonly waitingTtlMs: number;
  public readonly activeTtlMs: number;
  private readonly maxJoinFailures: number;
  private readonly rateLimitWindowMs: number;

  constructor(options: SessionManagerOptions = {}) {
    this.waitingTtlMs = options.waitingTtlMs ?? 15 * 60 * 1000; // 15 minutes while unpaired
    this.activeTtlMs = options.activeTtlMs ?? 60 * 60 * 1000; // 60 minutes once paired
    this.maxJoinFailures = options.maxJoinFailuresPerWindow ?? 12;
    this.rateLimitWindowMs = options.rateLimitWindowMs ?? 5 * 60 * 1000;
  }

  public static normalizeCode(raw: string): string {
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
  }

  public static sanitizeDeviceName(raw: string, fallbackKind: DeviceKind): string {
    const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 48);
    if (cleaned.length > 0) return cleaned;
    switch (fallbackKind) {
      case 'phone':
        return 'Perangkat HP';
      case 'tablet':
        return 'Tablet';
      case 'laptop':
        return 'Laptop';
      default:
        return 'Perangkat';
    }
  }

  public createSession(
    peerId: string,
    deviceName: string,
    deviceKind: DeviceKind,
    now = Date.now(),
  ): SessionRecord {
    // Clean up any previous session owned by this peer
    this.removePeer(peerId);

    const code = this.generateUniqueCode();
    const joinToken = crypto.randomBytes(16).toString('hex');

    const host: DeviceInfo = {
      id: peerId,
      name: SessionManager.sanitizeDeviceName(deviceName, deviceKind),
      kind: deviceKind,
      role: 'host',
    };

    const record: SessionRecord = {
      code,
      joinToken,
      createdAt: now,
      expiresAt: now + this.waitingTtlMs,
      host,
      guest: null,
      pendingGuest: null,
      verificationCode: null,
      locked: false,
    };

    this.sessions.set(code, record);
    this.peerToCode.set(peerId, code);
    return record;
  }

  public requestJoin(
    peerId: string,
    rawCode: string,
    deviceName: string,
    deviceKind: DeviceKind,
    clientKey: string,
    joinToken?: string,
    now = Date.now(),
  ): JoinResult {
    if (this.isRateLimited(clientKey, now)) {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        message: 'Terlalu banyak percobaan kode sesi. Silakan tunggu beberapa menit.',
      };
    }

    const code = SessionManager.normalizeCode(rawCode);
    const session = this.sessions.get(code);

    if (!session) {
      this.recordJoinFailure(clientKey, now);
      return {
        ok: false,
        code: 'SESSION_NOT_FOUND',
        message: 'Kode sesi tidak ditemukan atau sudah berakhir.',
      };
    }

    if (session.expiresAt <= now) {
      this.deleteSession(code);
      this.recordJoinFailure(clientKey, now);
      return {
        ok: false,
        code: 'SESSION_EXPIRED',
        message: 'Sesi sudah kedaluwarsa. Buat sesi baru di perangkat pengirim.',
      };
    }

    if (session.host.id === peerId) {
      return {
        ok: false,
        code: 'SESSION_FULL',
        message: 'Perangkat ini adalah pembuat sesi.',
      };
    }

    if (session.locked || session.guest !== null || session.pendingGuest !== null) {
      return {
        ok: false,
        code: 'SESSION_FULL',
        message: 'Sesi sudah penuh atau sedang menunggu persetujuan perangkat lain.',
      };
    }

    // Remove peer from any prior session
    this.removePeer(peerId);

    const usedQrToken = this.verifyJoinToken(session.joinToken, joinToken);
    const verificationCode = this.generateVerificationCode();

    const guestDevice: DeviceInfo = {
      id: peerId,
      name: SessionManager.sanitizeDeviceName(deviceName, deviceKind),
      kind: deviceKind,
      role: 'guest',
    };

    session.pendingGuest = {
      device: guestDevice,
      verificationCode,
      usedQrToken,
      requestedAt: now,
    };
    this.peerToCode.set(peerId, code);

    const pendingRequest: PendingPeerRequest = {
      peerId,
      device: guestDevice,
      verificationCode,
      usedQrToken,
    };

    return {
      ok: true,
      session,
      pendingRequest,
      self: guestDevice,
    };
  }

  public approvePendingPeer(hostPeerId: string, guestPeerId: string, now = Date.now()): ApprovalResult {
    const code = this.peerToCode.get(hostPeerId);
    if (!code) {
      return {
        ok: false,
        code: 'SESSION_NOT_FOUND',
        message: 'Sesi tidak ditemukan.',
      };
    }

    const session = this.sessions.get(code);
    if (!session) {
      return {
        ok: false,
        code: 'SESSION_NOT_FOUND',
        message: 'Sesi tidak ditemukan.',
      };
    }

    if (session.host.id !== hostPeerId) {
      return {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Hanya pembuat sesi yang dapat menyetujui perangkat.',
      };
    }

    if (!session.pendingGuest || session.pendingGuest.device.id !== guestPeerId) {
      return {
        ok: false,
        code: 'PEER_UNAVAILABLE',
        message: 'Permintaan perangkat sudah tidak tersedia atau terputus.',
      };
    }

    const approvedGuest = session.pendingGuest.device;
    const verificationCode = session.pendingGuest.verificationCode;

    session.guest = approvedGuest;
    session.pendingGuest = null;
    session.verificationCode = verificationCode;
    session.locked = true;
    session.expiresAt = now + this.activeTtlMs;

    return {
      ok: true,
      session,
      host: session.host,
      guest: approvedGuest,
      verificationCode,
    };
  }

  public rejectPendingPeer(hostPeerId: string, guestPeerId: string): {
    ok: boolean;
    rejectedPeerId?: string;
    code?: string;
  } {
    const code = this.peerToCode.get(hostPeerId);
    if (!code) return { ok: false };

    const session = this.sessions.get(code);
    if (!session || session.host.id !== hostPeerId) return { ok: false };
    if (!session.pendingGuest || session.pendingGuest.device.id !== guestPeerId) {
      return { ok: false };
    }

    session.pendingGuest = null;
    this.peerToCode.delete(guestPeerId);

    return { ok: true, rejectedPeerId: guestPeerId, code };
  }

  public getSessionByPeer(peerId: string): SessionRecord | null {
    const code = this.peerToCode.get(peerId);
    if (!code) return null;
    return this.sessions.get(code) ?? null;
  }

  public getPartnerPeerId(peerId: string): string | null {
    const session = this.getSessionByPeer(peerId);
    if (!session || !session.locked || !session.guest) return null;

    if (session.host.id === peerId) {
      return session.guest.id;
    }
    if (session.guest.id === peerId) {
      return session.host.id;
    }
    return null;
  }

  /**
   * Removes a peer from its session.
   * - If the host leaves or ends the session, the entire session is destroyed immediately.
   * - If the pending guest disconnects, the session stays open waiting for another peer.
   * - If an approved guest disconnects, the entire ephemeral session is destroyed to keep sessions single-use.
   */
  public removePeer(peerId: string): {
    destroyedSession: SessionRecord | null;
    notifyPeerIds: string[];
    pendingGuestCancelledForHostId?: string;
  } {
    const code = this.peerToCode.get(peerId);
    if (!code) {
      return { destroyedSession: null, notifyPeerIds: [] };
    }

    const session = this.sessions.get(code);
    this.peerToCode.delete(peerId);

    if (!session) {
      return { destroyedSession: null, notifyPeerIds: [] };
    }

    // If pending guest left before approval, keep host session open
    if (session.pendingGuest && session.pendingGuest.device.id === peerId) {
      session.pendingGuest = null;
      return {
        destroyedSession: null,
        notifyPeerIds: [],
        pendingGuestCancelledForHostId: session.host.id,
      };
    }

    // Host or approved guest disconnected -> tear down ephemeral session completely
    const notifyPeerIds: string[] = [];
    if (session.host.id !== peerId) {
      notifyPeerIds.push(session.host.id);
    }
    if (session.guest && session.guest.id !== peerId) {
      notifyPeerIds.push(session.guest.id);
    }
    if (session.pendingGuest && session.pendingGuest.device.id !== peerId) {
      notifyPeerIds.push(session.pendingGuest.device.id);
    }

    this.deleteSession(code);
    return { destroyedSession: session, notifyPeerIds };
  }

  public cleanupExpiredSessions(now = Date.now()): SessionRecord[] {
    const expired: SessionRecord[] = [];

    for (const [code, session] of this.sessions.entries()) {
      if (session.expiresAt <= now) {
        expired.push(session);
        this.deleteSession(code);
      }
    }

    // Also prune stale rate limit buckets
    for (const [key, timestamps] of this.joinFailures.entries()) {
      const recent = timestamps.filter((ts) => now - ts < this.rateLimitWindowMs);
      if (recent.length === 0) {
        this.joinFailures.delete(key);
      } else {
        this.joinFailures.set(key, recent);
      }
    }

    return expired;
  }

  public getStats(): { activeSessions: number; connectedPeers: number } {
    return {
      activeSessions: this.sessions.size,
      connectedPeers: this.peerToCode.size,
    };
  }

  private deleteSession(code: string): void {
    const session = this.sessions.get(code);
    if (!session) return;

    this.peerToCode.delete(session.host.id);
    if (session.guest) {
      this.peerToCode.delete(session.guest.id);
    }
    if (session.pendingGuest) {
      this.peerToCode.delete(session.pendingGuest.device.id);
    }
    this.sessions.delete(code);
  }

  private generateUniqueCode(): string {
    for (let attempt = 0; attempt < 20; attempt++) {
      const bytes = crypto.randomBytes(CODE_LENGTH);
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) {
        code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      }
      if (!this.sessions.has(code)) {
        return code;
      }
    }
    throw new Error('Failed to generate unique session code');
  }

  private generateVerificationCode(): string {
    const num = crypto.randomInt(1000, 10000);
    return String(num);
  }

  private verifyJoinToken(expected: string, provided?: string): boolean {
    if (!provided || typeof provided !== 'string') return false;
    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');
    if (expectedBuf.length !== providedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, providedBuf);
  }

  private isRateLimited(clientKey: string, now: number): boolean {
    const timestamps = this.joinFailures.get(clientKey);
    if (!timestamps) return false;
    const recent = timestamps.filter((ts) => now - ts < this.rateLimitWindowMs);
    this.joinFailures.set(clientKey, recent);
    return recent.length >= this.maxJoinFailures;
  }

  private recordJoinFailure(clientKey: string, now: number): void {
    const existing = this.joinFailures.get(clientKey) ?? [];
    const recent = existing.filter((ts) => now - ts < this.rateLimitWindowMs);
    recent.push(now);
    this.joinFailures.set(clientKey, recent);
  }
}
