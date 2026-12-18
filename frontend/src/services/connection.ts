import type {
  AppConfigResponse,
  ClientSignalMessage,
  DeviceInfo,
  DeviceKind,
  IceServerConfig,
  NetworkInfoResponse,
  PendingPeerRequest,
  ServerSignalMessage,
  SessionPhase,
  SignalIceCandidate,
  SignalSessionDescription,
  TransportRoute,
} from '../../../shared/types';

export interface ConnectionCallbacks {
  onPhaseChange: (phase: SessionPhase) => void;
  onSignalSocketChange: (online: boolean) => void;
  onSessionCreated: (info: {
    code: string;
    joinToken: string;
    expiresAt: number;
    self: DeviceInfo;
  }) => void;
  onJoinPending: (info: {
    code: string;
    verificationCode: string;
    hostDevice: DeviceInfo;
    self: DeviceInfo;
  }) => void;
  onPeerJoinRequest: (request: PendingPeerRequest | null) => void;
  onPaired: (info: {
    code: string;
    self: DeviceInfo;
    peer: DeviceInfo;
    verificationCode: string;
  }) => void;
  onRouteChange: (route: TransportRoute) => void;
  onDataChannelsState: (
    controlChannel: RTCDataChannel | null,
    dataChannel: RTCDataChannel | null,
    maxMessageSize: number,
  ) => void;
  onControlMessage: (data: string) => void;
  onDataBinaryMessage: (data: ArrayBuffer) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onSessionReset: (reason?: string) => void;
}

export function detectLocalDevice(): { name: string; kind: DeviceKind } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform ?? '' : '';

  if (/iPhone/i.test(ua)) return { name: 'iPhone', kind: 'phone' };
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && 'ontouchend' in document)) {
    return { name: 'iPad', kind: 'tablet' };
  }
  if (/Android/i.test(ua)) {
    return /Mobile/i.test(ua)
      ? { name: 'HP Android', kind: 'phone' }
      : { name: 'Tablet Android', kind: 'tablet' };
  }
  if (/Windows/i.test(ua) || /Win/i.test(platform)) {
    return { name: 'Laptop Windows', kind: 'laptop' };
  }
  if (/Macintosh|Mac OS/i.test(ua)) {
    return { name: 'MacBook / Mac', kind: 'laptop' };
  }
  if (/Linux/i.test(ua)) {
    return { name: 'Laptop Linux', kind: 'laptop' };
  }
  return { name: 'Perangkat Web', kind: 'unknown' };
}

const RAW_BACKEND_URL = (import.meta.env.VITE_BACKEND_URL as string | undefined)?.trim() ?? '';
const BACKEND_HTTP_BASE = RAW_BACKEND_URL.replace(/\/+$/, '');

export function hasExternalBackendUrl(): boolean {
  return BACKEND_HTTP_BASE.length > 0;
}

export function isVercelWithoutBackend(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.hostname.endsWith('.vercel.app') && !hasExternalBackendUrl();
}

function buildApiUrl(pathname: string): string {
  return BACKEND_HTTP_BASE ? `${BACKEND_HTTP_BASE}${pathname}` : pathname;
}

export async function fetchAppConfig(): Promise<AppConfigResponse> {
  try {
    const res = await fetch(buildApiUrl('/api/config'));
    if (res.ok) {
      return (await res.json()) as AppConfigResponse;
    }
  } catch {
    // Fallback to default public STUN below
  }
  return {
    iceServers: [
      { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ],
    sessionTtlMs: 15 * 60 * 1000,
    maxCodeLength: 6,
  };
}

export async function fetchNetworkInfo(): Promise<NetworkInfoResponse | null> {
  // Only query LAN IPs when running locally on localhost/private network
  if (hasExternalBackendUrl()) {
    return null;
  }
  try {
    const res = await fetch(buildApiUrl('/api/network-info'));
    if (res.ok) {
      return (await res.json()) as NetworkInfoResponse;
    }
  } catch {
    return null;
  }
  return null;
}

export class PeerConnectionService {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private channelsNotifiedOpen = false;
  private pendingIceCandidates: SignalIceCandidate[] = [];
  private iceServers: IceServerConfig[] = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private phase: SessionPhase = 'idle';
  private disposed = false;

  constructor(private readonly callbacks: ConnectionCallbacks) {}

  public async init(): Promise<void> {
    // Fetch ICE config in parallel so Render wake-up doesn't block initial WebSocket connect
    void fetchAppConfig().then((config) => {
      this.iceServers = config.iceServers;
    });
    try {
      await this.ensureSocketConnected();
    } catch {
      this.scheduleReconnect();
    }
  }

  public async createSession(deviceName: string, deviceKind: DeviceKind): Promise<void> {
    this.cleanupRtcOnly();
    await this.ensureSocketConnected();
    this.sendSignal({
      type: 'create-session',
      deviceName,
      deviceKind,
    });
  }

  public async joinSession(
    code: string,
    deviceName: string,
    deviceKind: DeviceKind,
    joinToken?: string,
  ): Promise<void> {
    this.cleanupRtcOnly();
    await this.ensureSocketConnected();
    this.sendSignal({
      type: 'join-session',
      code,
      joinToken,
      deviceName,
      deviceKind,
    });
  }

  public approvePeer(peerId: string): void {
    this.sendSignal({ type: 'approve-peer', peerId });
  }

  public rejectPeer(peerId: string, reason?: string): void {
    this.sendSignal({ type: 'reject-peer', peerId, reason });
    this.callbacks.onPeerJoinRequest(null);
  }

  public endSession(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSignal({ type: 'end-session' });
    }
    this.cleanupRtcOnly();
    this.setPhase('idle');
    this.callbacks.onPeerJoinRequest(null);
    this.callbacks.onSessionReset('Sesi telah diakhiri dan data sementara dibersihkan.');
  }

  public dispose(): void {
    this.disposed = true;
    this.cleanupRtcOnly();
    this.stopKeepalive();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
  }

  private setPhase(next: SessionPhase): void {
    this.phase = next;
    this.callbacks.onPhaseChange(next);
  }

  private getWebSocketUrl(): string {
    if (BACKEND_HTTP_BASE) {
      const wsBase = BACKEND_HTTP_BASE.replace(/^http/i, 'ws');
      return `${wsBase}/ws`;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws`;
  }

  private ensureSocketConnected(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      if (this.ws) {
        try {
          this.ws.close();
        } catch {
          // ignore
        }
      }

      const ws = new WebSocket(this.getWebSocketUrl());
      this.ws = ws;

      const onOpen = () => {
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onInitialError);
        this.reconnectAttempt = 0;
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.callbacks.onSignalSocketChange(true);
        this.startKeepalive();
        resolve();
      };

      const onInitialError = () => {
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onInitialError);
        this.callbacks.onSignalSocketChange(false);
        reject(new Error('Gagal terhubung ke server koordinasi (signaling).'));
      };

      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onInitialError);

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as ServerSignalMessage;
          this.handleSignalMessage(msg);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        this.callbacks.onSignalSocketChange(false);
        this.stopKeepalive();
        if (this.disposed) return;

        if (this.phase === 'waiting-peer' || this.phase === 'awaiting-approval') {
          this.setPhase('idle');
          this.callbacks.onSessionReset(
            'Koneksi ke server koordinasi terputus. Silakan mulai ulang sesi setelah tersambung kembali.',
          );
        } else if (this.phase !== 'connected' && this.phase !== 'idle') {
          this.callbacks.onNotice('Koneksi ke server koordinasi terputus. Mencoba menyambungkan ulang…');
        }
        this.scheduleReconnect();
      };
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delayMs = Math.min(5000, 1000 * 2 ** this.reconnectAttempt);
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 4);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed) return;
      void this.ensureSocketConnected().catch(() => {
        this.scheduleReconnect();
      });
    }, delayMs);
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.sendSignal({ type: 'ping' });
      }
    }, 25_000);
  }

  private stopKeepalive(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private sendSignal(msg: ClientSignalMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.callbacks.onError('Server koordinasi belum tersambung. Muat ulang halaman lalu coba lagi.');
      return;
    }
    this.ws.send(JSON.stringify(msg));
  }

  private async handleSignalMessage(msg: ServerSignalMessage): Promise<void> {
    switch (msg.type) {
      case 'pong':
        return;

      case 'session-created':
        this.callbacks.onPeerJoinRequest(null);
        this.callbacks.onSessionCreated({
          code: msg.code,
          joinToken: msg.joinToken,
          expiresAt: msg.expiresAt,
          self: msg.self,
        });
        this.setPhase('waiting-peer');
        return;

      case 'join-pending':
        this.callbacks.onJoinPending({
          code: msg.code,
          verificationCode: msg.verificationCode,
          hostDevice: msg.hostDevice,
          self: msg.self,
        });
        this.setPhase('awaiting-approval');
        return;

      case 'peer-join-request':
        this.callbacks.onPeerJoinRequest(msg.request);
        return;

      case 'peer-approved':
        this.callbacks.onPeerJoinRequest(null);
        this.callbacks.onPaired({
          code: msg.code,
          self: msg.self,
          peer: msg.peer,
          verificationCode: msg.verificationCode,
        });
        this.setPhase('connecting-p2p');
        await this.startWebRtc(msg.initiator);
        return;

      case 'peer-rejected':
        this.cleanupRtcOnly();
        this.setPhase('idle');
        this.callbacks.onError(msg.reason);
        this.callbacks.onSessionReset(msg.reason);
        return;

      case 'webrtc-offer':
        await this.handleRemoteOffer(msg.sdp);
        return;

      case 'webrtc-answer':
        await this.handleRemoteAnswer(msg.sdp);
        return;

      case 'webrtc-ice-candidate':
        await this.handleRemoteIceCandidate(msg.candidate);
        return;

      case 'peer-disconnected':
        if (this.phase === 'waiting-peer') {
          // Pending guest disconnected before host approval — keep session active
          this.callbacks.onPeerJoinRequest(null);
          this.callbacks.onNotice(msg.reason);
          return;
        }
        this.cleanupRtcOnly();
        this.setPhase('idle');
        this.callbacks.onPeerJoinRequest(null);
        this.callbacks.onSessionReset(msg.reason);
        return;

      case 'session-ended':
        this.cleanupRtcOnly();
        this.setPhase('idle');
        this.callbacks.onPeerJoinRequest(null);
        this.callbacks.onSessionReset(msg.reason);
        return;

      case 'error':
        this.callbacks.onError(msg.message);
        if (this.phase === 'awaiting-approval') {
          this.setPhase('idle');
        }
        return;
    }
  }

  private async startWebRtc(isInitiator: boolean): Promise<void> {
    this.cleanupRtcOnly();

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers as RTCIceServer[],
    });
    this.pc = pc;
    this.pendingIceCandidates = [];

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignal({
          type: 'webrtc-ice-candidate',
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (!this.pc || this.pc !== pc) return;
      switch (pc.connectionState) {
        case 'connected':
          void this.inspectTransportRoute(pc);
          break;
        case 'failed':
          this.callbacks.onError(
            'Koneksi P2P gagal dibuat (mungkin terhalang firewall/NAT ketat tanpa server relay TURN).',
          );
          this.cleanupRtcOnly();
          this.setPhase('idle');
          this.callbacks.onSessionReset('Koneksi P2P gagal. Silakan mulai sesi baru.');
          break;
        case 'disconnected':
          this.callbacks.onNotice('Koneksi P2P sempat terganggu, mencoba memulihkan…');
          break;
        case 'closed':
          if (this.phase === 'connected') {
            this.setPhase('idle');
          }
          break;
      }
    };

    if (isInitiator) {
      const control = pc.createDataChannel('private-share-control', {
        ordered: true,
      });
      // Unordered reliable SCTP channel eliminates Head-of-Line blocking on Wi-Fi
      const data = pc.createDataChannel('private-share-data', {
        ordered: false,
      });
      this.attachControlChannel(control, pc);
      this.attachDataChannel(data, pc);

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.sendSignal({
          type: 'webrtc-offer',
          sdp: { type: offer.type, sdp: offer.sdp },
        });
      } catch {
        this.callbacks.onError('Gagal memulai negosiasi WebRTC.');
      }
    } else {
      pc.ondatachannel = (event) => {
        if (event.channel.label === 'private-share-control') {
          this.attachControlChannel(event.channel, pc);
        } else {
          this.attachDataChannel(event.channel, pc);
        }
      };
    }
  }

  private maybeNotifyChannelsOpen(pc: RTCPeerConnection): void {
    if (
      !this.channelsNotifiedOpen &&
      this.controlChannel?.readyState === 'open' &&
      this.dataChannel?.readyState === 'open'
    ) {
      this.channelsNotifiedOpen = true;
      const maxMsgSize = pc.sctp?.maxMessageSize ?? 65536;
      this.setPhase('connected');
      this.callbacks.onDataChannelsState(this.controlChannel, this.dataChannel, maxMsgSize);
      void this.inspectTransportRoute(pc);
    }
  }

  private attachControlChannel(channel: RTCDataChannel, pc: RTCPeerConnection): void {
    this.controlChannel = channel;

    channel.onopen = () => {
      this.maybeNotifyChannelsOpen(pc);
    };

    channel.onmessage = (event) => {
      if (typeof event.data === 'string') {
        this.callbacks.onControlMessage(event.data);
      }
    };

    channel.onerror = () => {
      this.callbacks.onError('Terjadi gangguan pada jalur kontrol P2P.');
    };

    channel.onclose = () => {
      this.handleChannelClosed();
    };
  }

  private attachDataChannel(channel: RTCDataChannel, pc: RTCPeerConnection): void {
    this.dataChannel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 2 * 1024 * 1024; // 2 MiB keeps pipeline saturated

    channel.onopen = () => {
      this.maybeNotifyChannelsOpen(pc);
    };

    channel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.callbacks.onDataBinaryMessage(event.data);
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => this.callbacks.onDataBinaryMessage(buf));
      } else if (typeof event.data === 'string') {
        this.callbacks.onControlMessage(event.data);
      }
    };

    channel.onerror = () => {
      this.callbacks.onError('Terjadi gangguan pada jalur data P2P.');
    };

    channel.onclose = () => {
      this.handleChannelClosed();
    };
  }

  private handleChannelClosed(): void {
    this.channelsNotifiedOpen = false;
    this.callbacks.onDataChannelsState(null, null, 0);
    if (this.phase === 'connected') {
      this.setPhase('idle');
      this.callbacks.onSessionReset('Jalur transfer P2P ditutup.');
    }
  }

  private async handleRemoteOffer(sdp: SignalSessionDescription): Promise<void> {
    if (!this.pc) {
      await this.startWebRtc(false);
    }
    const pc = this.pc;
    if (!pc) return;

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp as RTCSessionDescriptionInit));
      await this.flushPendingIceCandidates(pc);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.sendSignal({
        type: 'webrtc-answer',
        sdp: { type: answer.type, sdp: answer.sdp },
      });
    } catch {
      this.callbacks.onError('Gagal memproses penawaran koneksi WebRTC.');
    }
  }

  private async handleRemoteAnswer(sdp: SignalSessionDescription): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp as RTCSessionDescriptionInit));
      await this.flushPendingIceCandidates(pc);
    } catch {
      this.callbacks.onError('Gagal menyelesaikan negosiasi WebRTC.');
    }
  }

  private async handleRemoteIceCandidate(candidate: SignalIceCandidate): Promise<void> {
    const pc = this.pc;
    if (!pc) return;

    if (!pc.remoteDescription) {
      this.pendingIceCandidates.push(candidate);
      return;
    }

    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate as RTCIceCandidateInit));
    } catch {
      // Ignore stale ICE candidates during teardown
    }
  }

  private async flushPendingIceCandidates(pc: RTCPeerConnection): Promise<void> {
    const queued = this.pendingIceCandidates;
    this.pendingIceCandidates = [];
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate as RTCIceCandidateInit));
      } catch {
        // Ignore individual invalid candidate
      }
    }
  }

  private async inspectTransportRoute(pc: RTCPeerConnection): Promise<void> {
    try {
      const stats = await pc.getStats();
      let selectedPair: Record<string, unknown> | null = null;
      const candidates = new Map<string, Record<string, unknown>>();

      stats.forEach((report) => {
        const record = report as unknown as Record<string, unknown>;
        if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
          candidates.set(report.id, record);
        }
        if (
          report.type === 'candidate-pair' &&
          (record.nominated === true || record.state === 'succeeded')
        ) {
          selectedPair = record;
        }
      });

      if (!selectedPair) {
        this.callbacks.onRouteChange('unknown');
        return;
      }

      const pair = selectedPair as Record<string, unknown>;
      const local = candidates.get(String(pair.localCandidateId ?? ''));
      const remote = candidates.get(String(pair.remoteCandidateId ?? ''));
      const isRelay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';

      this.callbacks.onRouteChange(isRelay ? 'relay' : 'direct-p2p');
    } catch {
      this.callbacks.onRouteChange('unknown');
    }
  }

  private cleanupRtcOnly(): void {
    this.pendingIceCandidates = [];
    this.channelsNotifiedOpen = false;
    this.callbacks.onRouteChange('unknown');
    this.callbacks.onDataChannelsState(null, null, 0);

    for (const ch of [this.controlChannel, this.dataChannel]) {
      if (!ch) continue;
      ch.onopen = null;
      ch.onmessage = null;
      ch.onerror = null;
      ch.onclose = null;
      try {
        ch.close();
      } catch {
        // ignore
      }
    }
    this.controlChannel = null;
    this.dataChannel = null;

    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.ondatachannel = null;
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
  }
}
