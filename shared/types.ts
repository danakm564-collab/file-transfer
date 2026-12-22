export type DeviceRole = 'host' | 'guest';

export type DeviceKind = 'laptop' | 'phone' | 'tablet' | 'unknown';

export interface DeviceInfo {
  id: string;
  name: string;
  kind: DeviceKind;
  role: DeviceRole;
}

export type SessionPhase =
  'idle' | 'waiting-peer' | 'awaiting-approval' | 'connecting-p2p' | 'connected' | 'ended';

export type TransportRoute = 'unknown' | 'direct-p2p' | 'relay';

export interface PendingPeerRequest {
  peerId: string;
  device: DeviceInfo;
  verificationCode: string;
  usedQrToken: boolean;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface NetworkInfoResponse {
  lanUrls: string[];
  wsPort: number;
  frontendPort: number;
}

export interface CloudVaultConfig {
  supportsRetention?: boolean;
  enabled: boolean;
  quotaBytes: number;
  retentionHours: number;
}

export interface AppConfigResponse {
  iceServers: IceServerConfig[];
  sessionTtlMs: number;
  maxCodeLength: number;
  cloudVault: CloudVaultConfig;
}

// ============================================================================
// Hybrid Cloud Vault Types (Cloudflare R2 + Neon Postgres, 500 MB / 24h)
// ============================================================================

export type ShareMode = 'p2p' | 'vault' | 'personal';

export interface VaultFileRecord {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'uploading' | 'ready';
  uploadedBy: string;
  createdAt: string;
  expiresAt: string;
}

export interface VaultSessionSummary {
  deleteAfter?: number;
  code: string;
  deviceName: string;
  quotaBytes: number;
  usedBytes: number;
  remainingBytes: number;
  createdAt: string;
  expiresAt: string;
  files: VaultFileRecord[];
}

export interface CreateVaultSessionResponse {
  session: VaultSessionSummary;
  ownerSecret: string;
}

export interface PresignUploadResponse {
  fileId: string;
  uploadUrl: string;
  expiresInSeconds: number;
  usedBytes: number;
  remainingBytes: number;
}

export interface MultipartPartPresign {
  partNumber: number;
  uploadUrl: string;
  sizeBytes: number;
}

export interface PresignMultipartResponse {
  fileId: string;
  uploadId: string;
  partSize: number;
  expiresInSeconds: number;
  parts: MultipartPartPresign[];
  usedBytes: number;
  remainingBytes: number;
}

export interface CompletedPartInput {
  partNumber: number;
  etag: string;
}

export interface PresignDownloadResponse {
  downloadUrl: string;
  fileName: string;
  sizeBytes: number;
  expiresInSeconds: number;
}

// ============================================================================
// WebSocket Signaling Messages (Client -> Backend)
// ============================================================================

export type ClientSignalMessage =
  | {
      type: 'create-session';
      deviceName: string;
      deviceKind: DeviceKind;
    }
  | {
      type: 'join-session';
      code: string;
      joinToken?: string;
      deviceName: string;
      deviceKind: DeviceKind;
    }
  | {
      type: 'approve-peer';
      peerId: string;
    }
  | {
      type: 'reject-peer';
      peerId: string;
      reason?: string;
    }
  | {
      type: 'webrtc-offer';
      sdp: SignalSessionDescription;
      laneId?: number;
    }
  | {
      type: 'webrtc-answer';
      sdp: SignalSessionDescription;
      laneId?: number;
    }
  | {
      type: 'webrtc-ice-candidate';
      candidate: SignalIceCandidate;
      laneId?: number;
    }
  | {
      type: 'end-session';
    }
  | {
      type: 'ping';
    };

// ============================================================================
// WebSocket Signaling Messages (Backend -> Client)
// ============================================================================

export type ServerSignalMessage =
  | {
      type: 'session-created';
      code: string;
      joinToken: string;
      expiresAt: number;
      self: DeviceInfo;
    }
  | {
      type: 'join-pending';
      code: string;
      verificationCode: string;
      hostDevice: DeviceInfo;
      self: DeviceInfo;
    }
  | {
      type: 'peer-join-request';
      request: PendingPeerRequest;
    }
  | {
      type: 'peer-approved';
      code: string;
      peer: DeviceInfo;
      self: DeviceInfo;
      initiator: boolean;
      verificationCode: string;
    }
  | {
      type: 'peer-rejected';
      reason: string;
    }
  | {
      type: 'webrtc-offer';
      sdp: SignalSessionDescription;
      laneId?: number;
    }
  | {
      type: 'webrtc-answer';
      sdp: SignalSessionDescription;
      laneId?: number;
    }
  | {
      type: 'webrtc-ice-candidate';
      candidate: SignalIceCandidate;
      laneId?: number;
    }
  | {
      type: 'peer-disconnected';
      reason: string;
    }
  | {
      type: 'session-ended';
      reason: string;
    }
  | {
      type: 'error';
      code:
        | 'INVALID_MESSAGE'
        | 'SESSION_NOT_FOUND'
        | 'SESSION_FULL'
        | 'SESSION_EXPIRED'
        | 'RATE_LIMITED'
        | 'UNAUTHORIZED'
        | 'PEER_UNAVAILABLE';
      message: string;
    }
  | {
      type: 'pong';
    };

// ============================================================================
// WebRTC DataChannel Control Protocol (Peer <-> Peer, never touches backend)
// ============================================================================

export interface FileOfferPayload {
  transferId: string;
  numericId: number;
  name: string;
  size: number;
  mimeType: string;
  chunkSize: number;
  totalChunks: number;
}

export type DataChannelControlMessage =
  | {
      type: 'file-offer';
      offer: FileOfferPayload;
    }
  | {
      type: 'file-accept';
      windowed?: boolean;
      transferId: string;
    }
  | { type: 'file-progress' | 'file-resume'; transferId: string; next: number }
  | {
      type: 'file-reject';
      transferId: string;
      reason?: string;
    }
  | {
      type: 'file-complete';
      transferId: string;
      totalBytes: number;
    }
  | {
      type: 'file-cancel';
      transferId: string;
      reason?: string;
    }
  | {
      type: 'file-received-ack';
      transferId: string;
    };

export type TransferDirection = 'send' | 'receive';

export type TransferStatus =
  'offered' | 'transferring' | 'completed' | 'cancelled' | 'rejected' | 'error';

export interface FileTransferItem {
  id: string;
  numericId: number;
  direction: TransferDirection;
  name: string;
  size: number;
  mimeType: string;
  transferredBytes: number;
  progress: number; // 0 to 100
  speedBytesPerSec: number;
  etaSeconds: number | null;
  status: TransferStatus;
  errorMessage?: string;
  downloadUrl?: string;
  downloaded?: boolean;
  createdAt: number;
  completedAt?: number;
}

export interface SignalSessionDescription {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}

export interface SignalIceCandidate {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}
