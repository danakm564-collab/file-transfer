import { Library, KeyControl, Personal, SendExtras, useAwake } from './components/Storage';
import { ExtraReceiver } from './components/ExtraReceiver';
import { hasStorage, historyEvent } from './services/localVault';
import { seal } from './services/packages';
import { VaultApiError, confirmSaved } from './services/vaultClient';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CloudVaultConfig,
  DeviceInfo,
  FileOfferPayload,
  FileTransferItem,
  PendingPeerRequest,
  SessionPhase,
  ShareMode,
  TransportRoute,
  VaultSessionSummary,
} from '../../shared/types';
import { ConfirmDialog } from './components/ConfirmDialog';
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
import { PairingLeftSheet, PairingRightSlate, usePairingState } from './components/PairingView';
import { ReceiveModal } from './components/ReceiveModal';
import { TransferProgress } from './components/TransferProgress';
import {
  VaultDock,
  VaultLeftSheet,
  VaultRightSlate,
  type ActiveVaultUpload,
} from './components/VaultView';
import {
  PeerConnectionService,
  detectLocalDevice,
  fetchNetworkInfo,
  hasExternalBackendUrl,
  isVercelWithoutBackend,
} from './services/connection';
import { FileTransferManager, formatBytes } from './services/fileTransfer';
import {
  MULTIPART_THRESHOLD_BYTES,
  abortVaultMultipartUpload,
  clearActiveVault,
  clearDownloadedVaultFileIds,
  completeVaultMultipartUpload,
  completeVaultUpload,
  createVaultSession,
  deleteVaultFile,
  deleteVaultSession,
  fetchVaultDownloadUrl,
  fetchVaultSession,
  loadActiveVault,
  loadDownloadedVaultFileIds,
  requestVaultMultipartUpload,
  requestVaultUpload,
  saveActiveVault,
  saveDownloadedVaultFileIds,
  uploadDirectlyToR2,
  uploadMultipartToR2,
  type DirectUploadHandle,
} from './services/vaultClient';

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function readInitialUrlParams(): {
  joinCode: string;
  joinToken?: string;
  vaultCode: string;
} {
  const params = new URLSearchParams(window.location.search);
  const rawJoin = params.get('join') ?? '';
  const joinCode = rawJoin
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
  const joinToken = params.get('token') ?? undefined;

  const rawVault = params.get('vault') ?? '';
  const vaultCode = rawVault
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);

  if (joinCode || joinToken || vaultCode) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
  return { joinCode, joinToken, vaultCode };
}

export function App() {
  const targets = useRef(new Map<number, FileTransferManager>());
  const [receivers, setReceivers] = useState<{ id: number; name: string }[]>([]);
  const [encrypt, setEncrypt] = useState(false);
  const [key, setKey] = useState('');
  const [full, setFull] = useState(false);
  const detected = useMemo(() => detectLocalDevice(), []);
  const initialParams = useMemo(() => readInitialUrlParams(), []);
  const savedVault = useMemo(() => loadActiveVault(), []);

  const [shareMode, setShareMode] = useState<ShareMode>(() => {
    if (initialParams.joinCode.length === 6) return 'p2p';
    if (initialParams.vaultCode.length === 6 || savedVault) return 'vault';
    return 'p2p';
  });

  const [deviceName, setDeviceName] = useState(detected.name);
  const [editingDevice, setEditingDevice] = useState(false);

  // P2P State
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

  // Cloud Vault (Neon Postgres + Cloudflare R2 500 MB / 24h) State
  const [cloudVaultConfig, setCloudVaultConfig] = useState<CloudVaultConfig>({
    enabled: false,
    quotaBytes: 500 * 1024 * 1024,
    retentionHours: 24,
  });
  const [vault, setVault] = useState<VaultSessionSummary | null>(null);
  const [vaultOwnerSecret, setVaultOwnerSecret] = useState<string | undefined>(
    savedVault?.ownerSecret,
  );
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultUploads, setVaultUploads] = useState<ActiveVaultUpload[]>([]);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [downloadedVaultIds, setDownloadedVaultIds] = useState<Set<string>>(() => new Set());
  const [vaultBulkDownloading, setVaultBulkDownloading] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [p2pBulkDownloading, setP2pBulkDownloading] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [downloadAllConfirm, setDownloadAllConfirm] = useState<'p2p' | 'vault' | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(() =>
    isVercelWithoutBackend()
      ? 'Frontend aktif di Vercel, tetapi variabel VITE_BACKEND_URL belum diatur di Project Settings Vercel.'
      : null,
  );
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const connectionRef = useRef<PeerConnectionService | null>(null);
  const transferRef = useRef<FileTransferManager | null>(null);
  const uploadHandlesRef = useRef<Map<string, DirectUploadHandle<unknown>>>(new Map());
  const autoJoinedRef = useRef(false);
  const restoredVaultRef = useRef(false);
  const prevOfferCountRef = useRef(0);
  const activeVaultCodeRef = useRef<string | null>(null);
  activeVaultCodeRef.current = vault?.code ?? null;

  useEffect(() => {
    if (!vault?.code) {
      setDownloadedVaultIds(new Set());
      return;
    }
    setDownloadedVaultIds(new Set(loadDownloadedVaultFileIds(vault.code)));
  }, [vault?.code]);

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

    void connection.init().then((cfg) => {
      if (cfg?.cloudVault) {
        setCloudVaultConfig(cfg.cloudVault);
      }
    });

    // Keep signaling awake right when mobile browser returns from Gallery / File Picker
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        connection.pokeKeepalive();
      }
    };

    const handleBeforeUnload = () => {
      connection.dispose();
      transferManager.reset();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      connection.dispose();
      transferManager.reset();
    };
  }, []);

  // Auto-join P2P if opened via ?join=XXXXXX
  useEffect(() => {
    if (signalOnline && initialParams.joinCode.length === 6 && !autoJoinedRef.current) {
      autoJoinedRef.current = true;
      setShareMode('p2p');
      void connectionRef.current?.joinSession(
        initialParams.joinCode,
        detected.name,
        detected.kind,
        initialParams.joinToken,
      );
    }
  }, [signalOnline, initialParams.joinCode, initialParams.joinToken, detected.name, detected.kind]);

  // Auto-open or restore Cloud Vault (anti-restart recovery after mobile tab reload!)
  useEffect(() => {
    if (!cloudVaultConfig.enabled || restoredVaultRef.current || shareMode !== 'vault') return;
    if (initialParams.joinCode.length === 6) return;

    const targetCode = initialParams.vaultCode || savedVault?.code || '';
    if (targetCode.length !== 6) return;

    restoredVaultRef.current = true;
    setShareMode('vault');
    setVaultBusy(true);
    void fetchVaultSession(targetCode)
      .then((summary) => {
        setVault(summary);
        const ownerSecret =
          savedVault && savedVault.code === summary.code ? savedVault.ownerSecret : undefined;
        setVaultOwnerSecret(ownerSecret);
        saveActiveVault({
          code: summary.code,
          ownerSecret,
          expiresAt: summary.expiresAt,
        });
      })
      .catch(() => {
        clearActiveVault();
        setVault(null);
        setVaultOwnerSecret(undefined);
      })
      .finally(() => {
        setVaultBusy(false);
      });
  }, [
    cloudVaultConfig.enabled,
    initialParams.joinCode,
    initialParams.vaultCode,
    savedVault,
    shareMode,
  ]);

  // Lightweight polling to keep Laptop & HP file lists synced inside an active Cloud Vault
  useEffect(() => {
    if (shareMode !== 'vault' || !vault) return;

    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void fetchVaultSession(vault.code)
        .then((summary) => {
          setVault(summary);
        })
        .catch((err) => {
          if (!(err instanceof VaultApiError) || ![404, 410].includes(err.status)) return;
          // Session may have been deleted or expired
          clearActiveVault();
          setVault(null);
          setVaultOwnerSecret(undefined);
          setNoticeMessage('Ruang penyimpanan sementara telah berakhir atau dihapus.');
        });
    };

    const timer = window.setInterval(refresh, 6000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [shareMode, vault]);

  // ============================================================================
  // P2P Handlers
  // ============================================================================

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
    setReceivers([]);
    connectionRef.current?.endSession();
  }, []);

  const handleFilesSelected = useCallback(
    (files: File[]) => {
      if (phase === 'connected') transferRef.current?.offerFiles(files);
      else if (!targets.current.size)
        setNoticeMessage('Tunggu penerima terhubung sebelum mengirim.');
      for (const target of targets.current.values()) target.offerFiles(files);
    },
    [phase],
  );

  const handleCancelTransfer = useCallback((id: string) => {
    transferRef.current?.cancelTransfer(id);
  }, []);

  const handleDownloadFile = useCallback((id: string) => {
    transferRef.current?.triggerDownload(id);
  }, []);

  const executeP2PDownloadAll = useCallback(async () => {
    const downloadable = transfers.filter(
      (item) =>
        item.direction === 'receive' && item.status === 'completed' && Boolean(item.downloadUrl),
    );
    if (downloadable.length === 0) return;

    let started = 0;
    try {
      for (let i = 0; i < downloadable.length; i++) {
        setP2pBulkDownloading({ current: i + 1, total: downloadable.length });
        const ok = transferRef.current?.triggerDownload(downloadable[i].id) ?? false;
        if (ok) started += 1;
        if (i < downloadable.length - 1) {
          await waitMs(250);
        }
      }
      if (started > 0) {
        setLiveAnnouncement(`${started} file mulai diunduh.`);
      }
    } finally {
      setP2pBulkDownloading(null);
    }
  }, [transfers]);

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

  // ============================================================================
  // Cloud Vault (R2 500 MB / 24h) Handlers
  // ============================================================================

  const handleCreateVault = useCallback(
    async (hours: number, deleteAfter: number) => {
      setErrorMessage(null);
      setNoticeMessage(null);
      setVaultBusy(true);
      try {
        const created = await createVaultSession(
          deviceName.trim() || detected.name,
          hours,
          deleteAfter,
        );
        setVault(created.session);
        setVaultOwnerSecret(created.ownerSecret);
        saveActiveVault({
          code: created.session.code,
          ownerSecret: created.ownerSecret,
          expiresAt: created.session.expiresAt,
        });
        setLiveAnnouncement(`Ruang sementara ${created.session.code} siap digunakan.`);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Gagal membuat ruang sementara.');
      } finally {
        setVaultBusy(false);
      }
    },
    [deviceName, detected.name],
  );

  const handleOpenVault = useCallback(async (code: string) => {
    setErrorMessage(null);
    setNoticeMessage(null);
    setVaultBusy(true);
    try {
      const summary = await fetchVaultSession(code);
      setVault(summary);
      setVaultOwnerSecret(undefined);
      saveActiveVault({
        code: summary.code,
        expiresAt: summary.expiresAt,
      });
      setLiveAnnouncement(`Terhubung ke ruang ${summary.code}.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Ruang tidak ditemukan.');
    } finally {
      setVaultBusy(false);
    }
  }, []);

  const handleVaultFilesSelected = useCallback(
    async (files: File[]) => {
      if (!vault) return;
      setErrorMessage(null);

      setFull(false);
      if (encrypt && !key) {
        setErrorMessage('Buat dan simpan kunci enkripsi sebelum mengunggah.');
        return;
      }
      // Quick client-side precheck against remaining 500 MB quota (server still enforces authoritatively)
      const totalSelected = files.reduce((sum, f) => sum + f.size, 0);
      if (totalSelected > vault.remainingBytes) {
        setFull(true);
        setErrorMessage(
          `Total file (${formatBytes(totalSelected)}) melebihi sisa kuota ruang (${formatBytes(
            vault.remainingBytes,
          )}). Hapus file lama terlebih dahulu.`,
        );
        return;
      }

      const uploaderName = deviceName.trim() || detected.name;

      for (const raw of files) {
        let file = raw;
        if (activeVaultCodeRef.current !== vault.code) break;
        const localId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        setVaultUploads((prev) => [
          {
            localId,
            name: file.name,
            size: file.size,
            loadedBytes: 0,
            progress: 0,
            speedBytesPerSec: 0,
            etaSeconds: null,
            status: 'reserving',
          },
          ...prev,
        ]);

        let reservedFileId: string | undefined;
        let multipartUploadId: string | undefined;
        try {
          if (encrypt) {
            file = await seal(raw, key);
            if (activeVaultCodeRef.current !== vault.code) return;
          }
          const useMultipart = file.size > MULTIPART_THRESHOLD_BYTES;

          if (useMultipart) {
            const mp = await requestVaultMultipartUpload(vault.code, {
              fileName: file.name,
              mimeType: file.type || 'application/octet-stream',
              sizeBytes: file.size,
              uploadedBy: uploaderName,
            });
            reservedFileId = mp.fileId;
            multipartUploadId = mp.uploadId;

            setVaultUploads((prev) =>
              prev.map((item) =>
                item.localId === localId
                  ? { ...item, fileId: mp.fileId, status: 'uploading' }
                  : item,
              ),
            );

            const handle = uploadMultipartToR2(file, mp.partSize, mp.parts, (info) => {
              setVaultUploads((prev) =>
                prev.map((item) =>
                  item.localId === localId
                    ? {
                        ...item,
                        loadedBytes: info.loadedBytes,
                        progress: info.progress,
                        speedBytesPerSec: info.speedBytesPerSec,
                        etaSeconds: info.etaSeconds,
                      }
                    : item,
                ),
              );
            });
            uploadHandlesRef.current.set(localId, handle);

            const completedParts = await handle.promise;
            uploadHandlesRef.current.delete(localId);

            setVaultUploads((prev) =>
              prev.map((item) =>
                item.localId === localId
                  ? { ...item, progress: 100, loadedBytes: file.size, status: 'verifying' }
                  : item,
              ),
            );

            const refreshed = await completeVaultMultipartUpload(
              vault.code,
              mp.fileId,
              mp.uploadId,
              completedParts,
            );
            setVault(refreshed);
          } else {
            const presigned = await requestVaultUpload(vault.code, {
              fileName: file.name,
              mimeType: file.type || 'application/octet-stream',
              sizeBytes: file.size,
              uploadedBy: uploaderName,
            });
            reservedFileId = presigned.fileId;

            setVaultUploads((prev) =>
              prev.map((item) =>
                item.localId === localId
                  ? { ...item, fileId: presigned.fileId, status: 'uploading' }
                  : item,
              ),
            );

            const handle = uploadDirectlyToR2(presigned.uploadUrl, file, (info) => {
              setVaultUploads((prev) =>
                prev.map((item) =>
                  item.localId === localId
                    ? {
                        ...item,
                        loadedBytes: info.loadedBytes,
                        progress: info.progress,
                        speedBytesPerSec: info.speedBytesPerSec,
                        etaSeconds: info.etaSeconds,
                      }
                    : item,
                ),
              );
            });
            uploadHandlesRef.current.set(localId, handle);

            await handle.promise;
            uploadHandlesRef.current.delete(localId);

            setVaultUploads((prev) =>
              prev.map((item) =>
                item.localId === localId
                  ? { ...item, progress: 100, loadedBytes: file.size, status: 'verifying' }
                  : item,
              ),
            );

            const refreshed = await completeVaultUpload(vault.code, presigned.fileId);
            setVault(refreshed);
          }

          setVaultUploads((prev) => prev.filter((item) => item.localId !== localId));
          historyEvent(file.name, file.size, 'Diunggah ke R2');
          setLiveAnnouncement(`${file.name} berhasil disimpan sementara di Cloudflare R2.`);
        } catch (err) {
          uploadHandlesRef.current.delete(localId);
          if (
            err instanceof VaultApiError &&
            ['GLOBAL_STORAGE_FULL', 'QUOTA_EXCEEDED'].includes(err.code)
          )
            setFull(true);
          const isAbort = err instanceof Error && err.message === 'ABORTED';

          if (reservedFileId) {
            if (multipartUploadId) {
              void abortVaultMultipartUpload(vault.code, reservedFileId, multipartUploadId)
                .then(setVault)
                .catch(() => undefined);
            } else {
              void deleteVaultFile(vault.code, reservedFileId)
                .then(setVault)
                .catch(() => undefined);
            }
          }

          if (isAbort) {
            setVaultUploads((prev) => prev.filter((item) => item.localId !== localId));
          } else {
            const msg = err instanceof Error ? err.message : 'Gagal mengunggah file.';
            setVaultUploads((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, status: 'error', errorMessage: msg } : item,
              ),
            );
          }
        }
      }
    },
    [vault, deviceName, detected.name, encrypt, key],
  );

  const handleCancelVaultUpload = useCallback((localId: string) => {
    const handle = uploadHandlesRef.current.get(localId);
    if (handle) {
      handle.abort();
    } else {
      setVaultUploads((prev) => prev.filter((item) => item.localId !== localId));
    }
  }, []);

  const handleDismissVaultUpload = useCallback((localId: string) => {
    setVaultUploads((prev) => prev.filter((item) => item.localId !== localId));
  }, []);

  const markVaultFileDownloaded = useCallback((code: string, fileId: string) => {
    setDownloadedVaultIds((prev) => {
      if (prev.has(fileId)) return prev;
      const next = new Set(prev);
      next.add(fileId);
      saveDownloadedVaultFileIds(code, next);
      return next;
    });
  }, []);

  const handleVaultDownload = useCallback(
    async (fileId: string) => {
      if (!vault) return;
      const vaultCode = vault.code;
      setDownloadingFileId(fileId);
      setErrorMessage(null);
      try {
        const res = await fetchVaultDownloadUrl(vaultCode, fileId);
        const a = document.createElement('a');
        a.href = res.downloadUrl;
        a.download = res.fileName;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        markVaultFileDownloaded(vaultCode, fileId);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Gagal menyiapkan tautan unduhan.');
      } finally {
        setDownloadingFileId(null);
      }
    },
    [vault, markVaultFileDownloaded],
  );

  const executeVaultDownloadAll = useCallback(async () => {
    if (!vault || vault.files.length === 0) return;
    const vaultCode = vault.code;
    const files = [...vault.files];
    setErrorMessage(null);

    let succeeded = 0;
    let failed = 0;

    try {
      for (let i = 0; i < files.length; i++) {
        if (activeVaultCodeRef.current !== vaultCode) break;
        const file = files[i];
        setVaultBulkDownloading({ current: i + 1, total: files.length });
        setDownloadingFileId(file.id);

        try {
          const res = await fetchVaultDownloadUrl(vaultCode, file.id);
          if (activeVaultCodeRef.current !== vaultCode) break;
          const a = document.createElement('a');
          a.href = res.downloadUrl;
          a.download = res.fileName;
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();
          markVaultFileDownloaded(vaultCode, file.id);
          succeeded += 1;
        } catch {
          failed += 1;
        }

        if (i < files.length - 1 && activeVaultCodeRef.current === vaultCode) {
          await waitMs(450);
        }
      }

      if (failed > 0) {
        setErrorMessage(
          succeeded > 0
            ? `${succeeded} file diunduh, tetapi ${failed} file gagal disiapkan.`
            : 'Gagal menyiapkan tautan unduhan untuk file di ruang ini.',
        );
      } else if (succeeded > 0) {
        setLiveAnnouncement(`${succeeded} file mulai diunduh.`);
      }
    } finally {
      setDownloadingFileId(null);
      setVaultBulkDownloading(null);
    }
  }, [vault, markVaultFileDownloaded]);

  const handleVaultDeleteFile = useCallback(
    async (fileId: string) => {
      if (!vault) return;
      const vaultCode = vault.code;
      setDeletingFileId(fileId);
      setErrorMessage(null);
      try {
        const refreshed = await deleteVaultFile(vaultCode, fileId);
        setVault(refreshed);
        setDownloadedVaultIds((prev) => {
          if (!prev.has(fileId)) return prev;
          const next = new Set(prev);
          next.delete(fileId);
          saveDownloadedVaultFileIds(vaultCode, next);
          return next;
        });
        setLiveAnnouncement('File dihapus dan kuota ruang telah dikembalikan.');
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Gagal menghapus file.');
      } finally {
        setDeletingFileId(null);
      }
    },
    [vault],
  );

  useAwake(
    transfers.some((t) => t.status === 'transferring') ||
      vaultUploads.some((t) => t.status !== 'error'),
  );
  useEffect(() => {
    setKey('');
    setEncrypt(false);
    setFull(false);
  }, [vault?.code]);
  const handleLeaveOrDeleteVault = useCallback(async () => {
    if (!vault) return;
    if (vaultOwnerSecret && !confirm('Hapus ruang dan semua file R2 untuk seluruh penerima?'))
      return;
    const vaultCode = vault.code;
    // Abort any running uploads first
    for (const handle of uploadHandlesRef.current.values()) {
      handle.abort();
    }
    uploadHandlesRef.current.clear();
    setVaultUploads([]);

    if (vaultOwnerSecret) {
      try {
        await deleteVaultSession(vaultCode, vaultOwnerSecret);
        clearDownloadedVaultFileIds(vaultCode);
        setNoticeMessage('Ruang sementara dan seluruh filenya di Cloudflare R2 telah dihapus.');
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Gagal menghapus ruang.');
        return;
      }
    } else {
      setNoticeMessage('Anda keluar dari ruang sementara. File mengikuti masa simpan ruang.');
    }

    clearActiveVault();
    setVault(null);
    setVaultOwnerSecret(undefined);
  }, [vault, vaultOwnerSecret]);

  const pairing = usePairingState({
    phase,
    sessionCode,
    joinToken,
    expiresAt,
    lanUrls,
    initialJoinCode: initialParams.joinCode,
    initialJoinToken: initialParams.joinToken,
    onJoinSession: handleJoinSession,
  });

  const signalState = signalOnline
    ? 'online'
    : !hasEverConnectedSignal && !isVercelWithoutBackend()
      ? 'connecting'
      : 'offline';

  const modeSwitch = (
    <div className="mode-switch" role="tablist" aria-label="Pilih mode transfer">
      <button
        type="button"
        role="tab"
        aria-selected={shareMode === 'p2p'}
        className="mode-switch-btn"
        onClick={() => {
          setErrorMessage(null);
          setShareMode('p2p');
        }}
      >
        Local Share
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={shareMode === 'vault'}
        className="mode-switch-btn"
        onClick={() => {
          setErrorMessage(null);
          setShareMode('vault');
        }}
      >
        Cloud Vault
      </button>
      <button
        type="button"
        role="tab"
        className="mode-switch-btn"
        aria-selected={shareMode === 'personal'}
        onClick={() => {
          setErrorMessage(null);
          setShareMode('personal');
        }}
      >
        Personal
      </button>
    </div>
  );

  const effectiveOrbPhase: SessionPhase =
    shareMode === 'vault' ? (vault ? 'connected' : 'idle') : phase;

  return (
    <div className="app-shell" data-phase={effectiveOrbPhase}>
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

        {shareMode === 'personal' ? (
          <Personal tabs={modeSwitch} />
        ) : shareMode === 'vault' ? (
          <main className="split-deck">
            <div className="deck-left">
              <VaultLeftSheet
                modeSwitch={modeSwitch}
                config={cloudVaultConfig}
                vault={vault}
                busy={vaultBusy}
                lanUrls={lanUrls}
                initialVaultCode={initialParams.vaultCode}
                onCreateVault={handleCreateVault}
                onOpenVault={handleOpenVault}
              />

              {vault && (
                <div className="ps-panel ps-stack">
                  <label>
                    <input
                      type="checkbox"
                      checked={encrypt}
                      onChange={(e) => setEncrypt(e.target.checked)}
                    />{' '}
                    Enkripsi unggahan berikutnya (.age)
                  </label>
                  {encrypt && <KeyControl value={key} update={setKey} />}
                  {!!vault.deleteAfter && (
                    <p className="quiet-copy">
                      Setiap file terhapus setelah {vault.deleteAfter} konfirmasi browser atau saat
                      kedaluwarsa.
                    </p>
                  )}
                  {!!vault.deleteAfter &&
                    vault.files
                      .filter((f) => downloadedVaultIds.has(f.id))
                      .map((f) => (
                        <button
                          className="btn btn-glass"
                          key={f.id}
                          onClick={async () => {
                            if (
                              !confirm(
                                'Pastikan ' +
                                  f.fileName +
                                  ' sudah tersimpan dan bisa dibuka. Konfirmasi ini dapat menghapus salinan di R2 untuk semua orang.',
                              )
                            )
                              return;
                            try {
                              const summary = await confirmSaved(vault.code, f.id);
                              if (activeVaultCodeRef.current === vault.code) {
                                setVault(summary);
                                setNoticeMessage(
                                  summary.files.some((x) => x.id === f.id)
                                    ? 'Konfirmasi tersimpan. Menunggu penerima lain.'
                                    : 'Target tercapai. File dihapus dari ruang.',
                                );
                              }
                            } catch {
                              setErrorMessage('Konfirmasi belum berhasil. Coba lagi.');
                            }
                          }}
                        >
                          Sudah tersimpan · {f.fileName}
                        </button>
                      ))}
                  {(full || vault.remainingBytes === 0) && (
                    <>
                      <p>Ruang tidak cukup. Pilih jalur lain lalu pilih ulang file.</p>
                      <div className="ps-actions">
                        <button
                          onClick={() => {
                            setErrorMessage(null);
                            setShareMode('p2p');
                          }}
                        >
                          Local Share
                        </button>
                        <button
                          onClick={() => {
                            setErrorMessage(null);
                            setShareMode('personal');
                          }}
                        >
                          Personal Cloud
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
              <VaultDock
                config={cloudVaultConfig}
                vault={vault}
                isOwner={Boolean(vaultOwnerSecret)}
                onLeaveOrDelete={handleLeaveOrDeleteVault}
              />
            </div>

            <VaultRightSlate
              config={cloudVaultConfig}
              vault={vault}
              uploads={vaultUploads}
              downloadingId={downloadingFileId}
              downloadedIds={downloadedVaultIds}
              bulkDownloading={vaultBulkDownloading}
              deletingId={deletingFileId}
              onFilesSelected={handleVaultFilesSelected}
              onCancelUpload={handleCancelVaultUpload}
              onDismissUpload={handleDismissVaultUpload}
              onDownloadFile={handleVaultDownload}
              onDownloadAll={() => setDownloadAllConfirm('vault')}
              onDeleteFile={handleVaultDeleteFile}
            />
          </main>
        ) : (
          <main className="split-deck">
            <div className="deck-left">
              {phase === 'connected' || receivers.length > 0 ? (
                <div className="glass-card">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                    <div className="peer-summary-row">
                      <div className="peer-summary-icon">
                        <DeviceKindIcon kind={peer?.kind ?? 'phone'} size={22} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <h2 className="section-heading">{peer?.name ?? 'Penerima tambahan'}</h2>
                        <p className="quiet-copy tabular">
                          {verificationCode
                            ? `Terverifikasi · ID ${verificationCode}`
                            : phase === 'connected'
                              ? 'Jalur P2P siap dipakai'
                              : 'Sesi utama telah berakhir.'}
                        </p>
                      </div>
                    </div>
                  </div>

                  <p className="quiet-copy">
                    {hasStorage()
                      ? 'File yang kamu terima otomatis masuk ke Local Vault di browser ini.'
                      : 'Unduh sebelum keluar. Browser ini tidak mendukung Local Vault.'}
                  </p>
                  {receivers.map(({ id, name }) => (
                    <ExtraReceiver
                      key={id}
                      id={id}
                      targets={targets.current}
                      name={name}
                      kind={detected.kind}
                      remove={() => setReceivers((prev) => prev.filter((n) => n.id !== id))}
                    />
                  ))}
                  {receivers.length < 3 && (
                    <button
                      className="btn btn-glass"
                      onClick={() =>
                        setReceivers((prev) => [...prev, { id: Date.now(), name: deviceName }])
                      }
                    >
                      Tambah penerima
                    </button>
                  )}
                  {phase !== 'connected' ? (
                    <button className="btn btn-glass" onClick={() => setReceivers([])}>
                      Akhiri semua sesi
                    </button>
                  ) : (
                    <label className="toggle-pill">
                      <span>Terima file otomatis</span>
                      <input
                        type="checkbox"
                        checked={autoAccept}
                        onChange={(e) => handleToggleAutoAccept(e.target.checked)}
                      />
                    </label>
                  )}
                </div>
              ) : (
                <PairingLeftSheet
                  modeSwitch={modeSwitch}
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

            {phase === 'connected' || receivers.length > 0 ? (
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

                {receivers.length > 0 && (
                  <p>Kiriman baru dibagikan ke semua penerima yang sudah terhubung.</p>
                )}
                <FilePicker onFilesSelected={handleFilesSelected} />
                <SendExtras send={handleFilesSelected} />

                <TransferProgress
                  items={transfers}
                  bulkDownloading={p2pBulkDownloading}
                  onCancel={handleCancelTransfer}
                  onDownload={handleDownloadFile}
                  onDownloadAll={() => setDownloadAllConfirm('p2p')}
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
        )}
        <Library
          vault={vault}
          send={phase === 'connected' && shareMode === 'p2p' ? handleFilesSelected : undefined}
        />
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

      {(() => {
        const isVaultConfirm = downloadAllConfirm === 'vault';
        const isP2pConfirm = downloadAllConfirm === 'p2p';
        const targetFiles = isVaultConfirm
          ? (vault?.files ?? []).map((f) => ({
              name: f.fileName,
              size: f.sizeBytes,
              downloaded: downloadedVaultIds.has(f.id),
            }))
          : isP2pConfirm
            ? transfers
                .filter(
                  (t) =>
                    t.direction === 'receive' && t.status === 'completed' && Boolean(t.downloadUrl),
                )
                .map((t) => ({
                  name: t.name,
                  size: t.size,
                  downloaded: Boolean(t.downloaded),
                }))
            : [];

        const totalBytes = targetFiles.reduce((acc, f) => acc + f.size, 0);
        const alreadyCount = targetFiles.filter((f) => f.downloaded).length;
        const subtitleParts = [`${targetFiles.length} file`, `Total ${formatBytes(totalBytes)}`];
        if (alreadyCount > 0) {
          subtitleParts.push(`${alreadyCount} sudah terunduh`);
        }

        return (
          <ConfirmDialog
            open={downloadAllConfirm !== null && targetFiles.length > 0}
            title="Yakin ingin mengunduh semua file?"
            subtitle={subtitleParts.join(' · ')}
            description="Semua file di daftar akan diunduh ke perangkat Anda. Browser mungkin meminta izin untuk mengunduh beberapa file sekaligus."
            fileNames={targetFiles.map((f) => f.name)}
            confirmLabel="Ya, Unduh Semua"
            cancelLabel="Cancel"
            onConfirm={() => {
              const mode = downloadAllConfirm;
              setDownloadAllConfirm(null);
              if (mode === 'vault') {
                void executeVaultDownloadAll();
              } else if (mode === 'p2p') {
                void executeP2PDownloadAll();
              }
            }}
            onCancel={() => setDownloadAllConfirm(null)}
          />
        );
      })()}

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
    </div>
  );
}
