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
import { AlertIcon, CloseIcon, FileIcon, ShareLogoIcon } from './components/Icons';
import { PairingView } from './components/PairingView';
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
    // Strip one-time token from URL bar / browser history immediately
    window.history.replaceState({}, document.title, window.location.pathname);
  }
  return { code, token };
}

export function App() {
  const detected = useMemo(() => detectLocalDevice(), []);
  const initialParams = useMemo(() => readInitialJoinParams(), []);

  const [deviceName, setDeviceName] = useState(detected.name);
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
      ? 'Frontend aktif di Vercel, tetapi variabel VITE_BACKEND_URL belum diatur. Deploy folder backend (mis. di Render/Railway) lalu set VITE_BACKEND_URL di Project Settings Vercel agar WebSocket signaling aktif.'
      : null,
  );
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const connectionRef = useRef<PeerConnectionService | null>(null);
  const transferRef = useRef<FileTransferManager | null>(null);
  const autoJoinedRef = useRef(false);
  const prevOfferCountRef = useRef(0);

  // Open receive modal automatically whenever a brand new file offer arrives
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

  // Auto-join once signaling socket is online when opened via QR link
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

  return (
    <div className="app-shell">
      <div className="app-frame">
        <header className="app-header">
          <div className="brand-lockup">
            <div className="brand-mark" aria-hidden="true">
              <ShareLogoIcon size={21} />
            </div>
            <div>
              <h1 className="brand-title">Private Share</h1>
              <p className="brand-subtitle">Transfer file P2P sementara antar perangkat</p>
            </div>
          </div>

          <div
            className="signal-pill"
            data-state={
              signalOnline ? 'online' : !hasEverConnectedSignal && !isVercelWithoutBackend() ? 'connecting' : 'offline'
            }
            title={
              signalOnline
                ? 'Server koordinasi sinyal aktif'
                : !hasEverConnectedSignal && !isVercelWithoutBackend()
                  ? 'Sedang menyambungkan ke server koordinasi'
                  : 'Server koordinasi belum tersambung'
            }
          >
            <span className="signal-dot" aria-hidden="true" />
            <span>
              {signalOnline
                ? 'Siap'
                : !hasEverConnectedSignal && !isVercelWithoutBackend()
                  ? 'Menghubungkan…'
                  : 'Offline'}
            </span>
          </div>
        </header>

        {!signalOnline && hasExternalBackendUrl() && (
          <div className="banner" data-tone="info" role="status">
            <span className="banner-text">
              Menghubungkan ke server koordinasi… Jika server Render baru bangun dari mode hemat,
              proses ini biasanya memakan 30–50 detik lalu otomatis siap.
            </span>
          </div>
        )}

        {errorMessage && (
          <div className="banner" data-tone="error" role="alert">
            <AlertIcon size={18} style={{ flexShrink: 0, marginTop: 1 }} />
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

        <main className="main-surface">
          <div className="surface-section">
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
            <>
              {pendingOffers.length > 0 && !receiveModalOpen && (
                <div className="surface-section" style={{ paddingBlock: 14 }}>
                  <div className="status-bar">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <FileIcon size={18} />
                      <span>
                        <strong>{pendingOffers.length} file masuk</strong> menunggu persetujuan Anda
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setReceiveModalOpen(true)}
                    >
                      Tinjau File
                    </button>
                  </div>
                </div>
              )}

              <div className="surface-section">
                <FilePicker onFilesSelected={handleFilesSelected} />
                <label className="fast-toggle">
                  <input
                    type="checkbox"
                    checked={autoAccept}
                    onChange={(e) => handleToggleAutoAccept(e.target.checked)}
                  />
                  <span>Terima file masuk secara otomatis selama sesi ini (tanpa dialog konfirmasi)</span>
                </label>
              </div>

              {transfers.length > 0 && (
                <div className="surface-section">
                  <TransferProgress
                    items={transfers}
                    onCancel={handleCancelTransfer}
                    onDownload={handleDownloadFile}
                    onRemove={handleRemoveTransfer}
                  />
                </div>
              )}
            </>
          ) : (
            <div className="surface-section">
              <PairingView
                phase={phase}
                deviceName={deviceName}
                onDeviceNameChange={setDeviceName}
                sessionCode={sessionCode}
                joinToken={joinToken}
                expiresAt={expiresAt}
                lanUrls={lanUrls}
                pendingRequest={pendingRequest}
                guestPendingInfo={guestPendingInfo}
                initialJoinCode={initialParams.code}
                initialJoinToken={initialParams.token}
                signalOnline={signalOnline}
                onCreateSession={handleCreateSession}
                onJoinSession={handleJoinSession}
                onApprovePeer={handleApprovePeer}
                onRejectPeer={handleRejectPeer}
                onCancelPending={handleEndSession}
              />
            </div>
          )}
        </main>

        <footer className="app-footer">
          <p>
            File dikirim langsung antar perangkat melalui WebRTC DataChannel (DTLS terenkripsi)
            dan tidak pernah disimpan di server.
          </p>
          <p>
            Menutup halaman atau menekan Akhiri Sesi akan langsung menghapus data sesi sementara.
          </p>
        </footer>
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
