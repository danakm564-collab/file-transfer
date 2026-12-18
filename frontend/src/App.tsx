import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DeviceInfo,
  FileOfferPayload,
  FileTransferItem,
  PendingPeerRequest,
  SessionPhase,
  TransportRoute,
} from '../../shared/types';
import { DeviceStatus } from './components/DeviceStatus';
import { FilePicker } from './components/FilePicker';
import {
  AlertIcon,
  CloseIcon,
  DeviceKindIcon,
  EditIcon,
  FileIcon,
  ShareLogoIcon,
} from './components/Icons';
import {
  PairingLeftSheet,
  PairingRightSlate,
  usePairingState,
} from './components/PairingView';
import { ReceiveModal } from './components/ReceiveModal';
import { TransferProgress } from './components/TransferProgress';
import {
  PeerConnectionService,
  detectLocalDevice,
  fetchNetworkInfo,
  hasExternalBackendUrl,
  isVercelWithoutBackend,
} from './services/connection';
import { FileTransferManager } from './services/fileTransfer';

function readInitialJoinParams(): { code: string; token?: string } {
  const params = new URLSearchParams(window.location.search);
  const rawCode = params.get('join') ?? '';
  const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const token = params.get('token') ?? undefined;

  if (code || token) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
  return { code, token };
}

export function App() {
  const detected = useMemo(() => detectLocalDevice(), []);
  const initialParams = useMemo(() => readInitialJoinParams(), []);

  const [deviceName, setDeviceName] = useState(detected.name);
  const [editingDevice, setEditingDevice] = useState(false);

  const [phase, setPhase] = useState<SessionPhase>('idle');
  const [signalOnline, setSignalOnline] = useState(false);
  const [hasEverConnectedSignal, setHasEverConnectedSignal] = useState(false);

  const [sessionCode, setSessionCode] = useState<string | null>(null);
  const [joinToken, setJoinToken] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [verificationCode, setVerificationCode] = useState<string | null>(null);

  const [peer, setPeer] = useState<DeviceInfo | null>(null);
  const [pendingRequest, setPendingRequest] = useState<PendingPeerRequest | null>(null);
  const [guestPendingInfo, setGuestPendingInfo] = useState<{
    code: string;
    verificationCode: string;
    hostDevice: DeviceInfo;
  } | null>(null);

  const [transportRoute, setTransportRoute] = useState<TransportRoute>('unknown');
  const [activeLanes, setActiveLanes] = useState(0);
  const [lanUrls, setLanUrls] = useState<string[]>([]);

  const [transfers, setTransfers] = useState<FileTransferItem[]>([]);
  const [pendingOffers, setPendingOffers] = useState<FileOfferPayload[]>([]);
  const [receiveModalOpen, setReceiveModalOpen] = useState(false);
  const [autoAccept, setAutoAccept] = useState(false);

  const [errorMessage, setErrorMessage] = useState<string | null>(() =>
    isVercelWithoutBackend()
      ? 'Frontend aktif di Vercel, tetapi variabel VITE_BACKEND_URL belum diatur di Project Settings Vercel.'
      : null,
  );
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const connectionRef = useRef<PeerConnectionService | null>(null);
  const transferRef = useRef<FileTransferManager | null>(null);
  const autoJoinedRef = useRef(false);
  const prevOfferCountRef = useRef(0);

  useEffect(() => {
    if (pendingOffers.length > prevOfferCountRef.current) {
      setReceiveModalOpen(true);
    }
    if (pendingOffers.length === 0) {
      setReceiveModalOpen(false);
    }
    prevOfferCountRef.current = pendingOffers.length;
  }, [pendingOffers.length]);

  useEffect(() => {
    void fetchNetworkInfo().then((info) => {
      if (info?.lanUrls) {
        setLanUrls(info.lanUrls);
      }
    });

    const transferManager = new FileTransferManager({
      onTransfersChange: setTransfers,
      onPendingOffersChange: setPendingOffers,
      onStatusAnnouncement: setLiveAnnouncement,
    });
    transferRef.current = transferManager;

    const connection = new PeerConnectionService({
      onPhaseChange: setPhase,
      onSignalSocketChange: (online) => {
        setSignalOnline(online);
        if (online) {
          setHasEverConnectedSignal(true);
        }
      },
      onSessionCreated: (info) => {
        setErrorMessage(null);
        setNoticeMessage(null);
        setSessionCode(info.code);
        setJoinToken(info.joinToken);
        setExpiresAt(info.expiresAt);
        setPeer(null);
        setVerificationCode(null);
        setGuestPendingInfo(null);
      },
      onJoinPending: (info) => {
        setErrorMessage(null);
        setNoticeMessage(null);
        setSessionCode(info.code);
        setVerificationCode(info.verificationCode);
        setGuestPendingInfo({
          code: info.code,
          verificationCode: info.verificationCode,
          hostDevice: info.hostDevice,
        });
      },
      onPeerJoinRequest: (request) => {
        setPendingRequest(request);
      },
      onPaired: (info) => {
        setErrorMessage(null);
        setNoticeMessage(null);
        setSessionCode(info.code);
        setPeer(info.peer);
        setVerificationCode(info.verificationCode);
        setGuestPendingInfo(null);
        setPendingRequest(null);
      },
      onRouteChange: setTransportRoute,
      onDataChannelsState: (controlChannel, dataChannels, maxMessageSize) => {
        setActiveLanes(dataChannels.length);
        transferManager.attachChannels(controlChannel, dataChannels, maxMessageSize);
      },
      onControlMessage: (data) => {
        transferManager.handleControlRaw(data);
      },
      onDataBinaryMessage: (data) => {
        transferManager.handleBinaryChunk(data);
      },
      onNotice: (message) => {
        setNoticeMessage(message);
        setLiveAnnouncement(message);
      },
      onError: (message) => {
        setErrorMessage(message);
        setLiveAnnouncement(message);
      },
      onSessionReset: (reason) => {
        transferManager.reset();
        transferManager.setAutoAccept(false);
        setAutoAccept(false);
        setSessionCode(null);
        setJoinToken(null);
        setExpiresAt(null);
        setVerificationCode(null);
        setPeer(null);
        setPendingRequest(null);
        setGuestPendingInfo(null);
        setTransportRoute('unknown');
        setActiveLanes(0);
        if (reason) {
          setNoticeMessage(reason);
        }
      },
    });
    connectionRef.current = connection;

    void connection.init();

    const handleBeforeUnload = () => {
      connection.dispose();
      transferManager.reset();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      connection.dispose();
      transferManager.reset();
    };
  }, []);

  useEffect(() => {
    if (signalOnline && initialParams.code.length === 6 && !autoJoinedRef.current) {
      autoJoinedRef.current = true;
      void connectionRef.current?.joinSession(
        initialParams.code,
        detected.name,
        detected.kind,
        initialParams.token,
      );
    }
  }, [signalOnline, initialParams.code, initialParams.token, detected.name, detected.kind]);

  const handleCreateSession = useCallback(() => {
    setErrorMessage(null);
    setNoticeMessage(null);
    void connectionRef.current?.createSession(deviceName.trim() || detected.name, detected.kind);
  }, [deviceName, detected.kind, detected.name]);

  const handleJoinSession = useCallback(
    (code: string, token?: string) => {
      setErrorMessage(null);
      setNoticeMessage(null);
      void connectionRef.current?.joinSession(
        code,
        deviceName.trim() || detected.name,
        detected.kind,
        token,
      );
    },
    [deviceName, detected.kind, detected.name],
  );

  const handleApprovePeer = useCallback((peerId: string) => {
    connectionRef.current?.approvePeer(peerId);
  }, []);

  const handleRejectPeer = useCallback((peerId: string) => {
    connectionRef.current?.rejectPeer(peerId);
  }, []);

  const handleEndSession = useCallback(() => {
    connectionRef.current?.endSession();
  }, []);

  const handleFilesSelected = useCallback((files: File[]) => {
    transferRef.current?.offerFiles(files);
  }, []);

  const handleCancelTransfer = useCallback((id: string) => {
    transferRef.current?.cancelTransfer(id);
  }, []);

  const handleDownloadFile = useCallback((id: string) => {
    transferRef.current?.triggerDownload(id);
  }, []);

  const handleRemoveTransfer = useCallback((id: string) => {
    transferRef.current?.removeFinishedItem(id);
  }, []);

  const handleAcceptOffer = useCallback((id: string) => {
    transferRef.current?.acceptOffer(id);
  }, []);

  const handleAcceptAllOffers = useCallback(() => {
    transferRef.current?.acceptAllOffers();
  }, []);

  const handleRejectOffer = useCallback((id: string) => {
    transferRef.current?.rejectOffer(id);
  }, []);

  const handleToggleAutoAccept = useCallback((checked: boolean) => {
    setAutoAccept(checked);
    transferRef.current?.setAutoAccept(checked);
  }, []);

  const pairing = usePairingState({
    phase,
    sessionCode,
    joinToken,
    expiresAt,
    lanUrls,
    initialJoinCode: initialParams.code,
    initialJoinToken: initialParams.token,
    onJoinSession: handleJoinSession,
  });

  const signalState = signalOnline
    ? 'online'
    : !hasEverConnectedSignal && !isVercelWithoutBackend()
      ? 'connecting'
      : 'offline';

  return (
    <div className="app-shell" data-phase={phase}>
      <div className="optical-stage" aria-hidden="true">
        <div className="optical-halo" />
        <div className="solar-orb" />
      </div>

      <div className="app-frame">
        <header className="top-bar">
          <div className="brand-lockup">
            <div className="brand-mark" aria-hidden="true">
              <ShareLogoIcon size={19} />
            </div>
            <h1 className="brand-title">Private Share</h1>
          </div>

          <div className="top-controls">
            {editingDevice ? (
              <input
                type="text"
                maxLength={48}
                className="device-inline-input"
                aria-label="Ubah nama perangkat"
                value={deviceName}
                autoFocus
                onChange={(e) => setDeviceName(e.target.value)}
                onBlur={() => {
                  if (!deviceName.trim()) setDeviceName(detected.name);
                  setEditingDevice(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === 'Escape') {
                    if (!deviceName.trim()) setDeviceName(detected.name);
                    setEditingDevice(false);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="glass-pill device-chip"
                onClick={() => setEditingDevice(true)}
                title="Klik untuk ubah nama perangkat"
              >
                <DeviceKindIcon kind={detected.kind} size={15} />
                <span className="device-chip-name">{deviceName}</span>
                <span className="device-edit-icon">
                  <EditIcon size={13} />
                </span>
              </button>
            )}

            <div className="glass-pill" data-state={signalState}>
              <span className="signal-dot" aria-hidden="true" />
              <span>
                {signalState === 'online'
                  ? 'Siap'
                  : signalState === 'connecting'
                    ? 'Menghubungkan…'
                    : 'Offline'}
              </span>
            </div>
          </div>
        </header>

        {!signalOnline && hasExternalBackendUrl() && (
          <div className="banner" data-tone="info" role="status">
            <span className="banner-text">
              Menghubungkan ke server koordinasi… Jika server baru bangun dari mode hemat, tunggu
              30–50 detik lalu otomatis siap.
            </span>
          </div>
        )}

        {errorMessage && (
          <div className="banner" data-tone="error" role="alert">
            <AlertIcon size={18} style={{ flexShrink: 0 }} />
            <span className="banner-text">{errorMessage}</span>
            <button
              type="button"
              className="banner-close"
              onClick={() => setErrorMessage(null)}
              aria-label="Tutup pesan kesalahan"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        )}

        {noticeMessage && (
          <div className="banner" data-tone="info" role="status">
            <span className="banner-text">{noticeMessage}</span>
            <button
              type="button"
              className="banner-close"
              onClick={() => setNoticeMessage(null)}
              aria-label="Tutup pemberitahuan"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        )}

        <main className="split-deck">
          <div className="deck-left">
            {phase === 'connected' ? (
              <div className="glass-card">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  <div className="peer-summary-row">
                    <div className="peer-summary-icon">
                      <DeviceKindIcon kind={peer?.kind ?? 'phone'} size={22} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <h2 className="section-heading">{peer?.name ?? 'Perangkat Lawan'}</h2>
                      <p className="quiet-copy tabular">
                        {verificationCode ? `Terverifikasi · ID ${verificationCode}` : 'Jalur P2P siap dipakai'}
                      </p>
                    </div>
                  </div>
                </div>

                <label className="toggle-pill">
                  <span>Terima file otomatis</span>
                  <input
                    type="checkbox"
                    checked={autoAccept}
                    onChange={(e) => handleToggleAutoAccept(e.target.checked)}
                  />
                </label>
              </div>
            ) : (
              <PairingLeftSheet
                phase={phase}
                signalOnline={signalOnline}
                pendingRequest={pendingRequest}
                guestPendingInfo={guestPendingInfo}
                pairing={pairing}
                onCreateSession={handleCreateSession}
                onApprovePeer={handleApprovePeer}
                onRejectPeer={handleRejectPeer}
                onCancelPending={handleEndSession}
              />
            )}

            <DeviceStatus
              phase={phase}
              peer={peer}
              sessionCode={sessionCode}
              verificationCode={verificationCode}
              transportRoute={transportRoute}
              activeLanes={activeLanes}
              onEndSession={handleEndSession}
            />
          </div>

          {phase === 'connected' ? (
            <section
              className="porcelain-slate"
              data-mobile-first="true"
              aria-label="Area kirim dan terima file"
            >
              {pendingOffers.length > 0 && !receiveModalOpen && (
                <div className="pending-offers-bar">
                  <div className="pending-offers-label">
                    <FileIcon size={18} />
                    <span>
                      <strong>{pendingOffers.length} file masuk</strong> menunggu persetujuan
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn obsidian-btn btn-sm"
                    onClick={() => setReceiveModalOpen(true)}
                  >
                    Tinjau
                  </button>
                </div>
              )}

              <FilePicker onFilesSelected={handleFilesSelected} />

              <TransferProgress
                items={transfers}
                onCancel={handleCancelTransfer}
                onDownload={handleDownloadFile}
                onRemove={handleRemoveTransfer}
              />
            </section>
          ) : (
            <PairingRightSlate
              phase={phase}
              sessionCode={sessionCode}
              hasPendingApproval={Boolean(pendingRequest)}
              pairing={pairing}
            />
          )}
        </main>
      </div>

      <ReceiveModal
        offers={pendingOffers}
        peerName={peer?.name ?? 'Perangkat Lawan'}
        open={receiveModalOpen}
        onDismiss={() => setReceiveModalOpen(false)}
        onAccept={handleAcceptOffer}
        onAcceptAll={handleAcceptAllOffers}
        onReject={handleRejectOffer}
      />

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
    </div>
  );
}
