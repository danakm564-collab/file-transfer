import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import type {
  DeviceInfo,
  PendingPeerRequest,
  SessionPhase,
} from '../../../shared/types';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DeviceKindIcon,
  QrIcon,
  ShieldCheckIcon,
} from './Icons';

interface PairingViewProps {
  phase: SessionPhase;
  deviceName: string;
  onDeviceNameChange: (name: string) => void;
  sessionCode: string | null;
  joinToken: string | null;
  expiresAt: number | null;
  lanUrls: string[];
  pendingRequest: PendingPeerRequest | null;
  guestPendingInfo: {
    code: string;
    verificationCode: string;
    hostDevice: DeviceInfo;
  } | null;
  initialJoinCode: string;
  initialJoinToken?: string;
  signalOnline: boolean;
  onCreateSession: () => void;
  onJoinSession: (code: string, token?: string) => void;
  onApprovePeer: (peerId: string) => void;
  onRejectPeer: (peerId: string) => void;
  onCancelPending: () => void;
}

export function PairingView({
  phase,
  deviceName,
  onDeviceNameChange,
  sessionCode,
  joinToken,
  expiresAt,
  lanUrls,
  pendingRequest,
  guestPendingInfo,
  initialJoinCode,
  initialJoinToken,
  signalOnline,
  onCreateSession,
  onJoinSession,
  onApprovePeer,
  onRejectPeer,
  onCancelPending,
}: PairingViewProps) {
  const [mode, setMode] = useState<'create' | 'join'>(initialJoinCode ? 'join' : 'create');
  const [codeInput, setCodeInput] = useState(initialJoinCode);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [selectedOrigin, setSelectedOrigin] = useState<string>('');
  const [copiedType, setCopiedType] = useState<'link' | 'code' | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

  const deviceInputId = useId();
  const codeInputId = useId();
  const originSelectId = useId();

  // Pick best share origin for QR code (prefer Wi-Fi LAN IP when opened on localhost)
  const originOptions = useMemo(() => {
    const current = window.location.origin;
    const isLocalhost =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const set = new Set<string>();
    if (isLocalhost) {
      for (const u of lanUrls) set.add(u);
      set.add(current);
    } else {
      set.add(current);
      for (const u of lanUrls) set.add(u);
    }
    return Array.from(set);
  }, [lanUrls]);

  useEffect(() => {
    if (originOptions.length > 0 && !originOptions.includes(selectedOrigin)) {
      setSelectedOrigin(originOptions[0]);
    }
  }, [originOptions, selectedOrigin]);

  const shareUrl = useMemo(() => {
    if (!sessionCode) return '';
    const base = selectedOrigin || window.location.origin;
    const params = new URLSearchParams({ join: sessionCode });
    if (joinToken) params.set('token', joinToken);
    return `${base}/?${params.toString()}`;
  }, [selectedOrigin, sessionCode, joinToken]);

  // Generate QR code 100% locally in browser — session token never touches any 3rd-party server
  useEffect(() => {
    let active = true;
    if (!shareUrl) {
      setQrDataUrl('');
      return;
    }

    QRCode.toDataURL(shareUrl, {
      width: 352,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#101820',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });

    return () => {
      active = false;
    };
  }, [shareUrl]);

  // Live session expiry countdown while waiting
  useEffect(() => {
    if (!expiresAt || phase !== 'waiting-peer') {
      setRemainingSeconds(null);
      return;
    }

    const update = () => {
      setRemainingSeconds(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, phase]);

  const copyText = async (value: string, type: 'link' | 'code') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedType(type);
      window.setTimeout(() => setCopiedType(null), 1800);
    } catch {
      // Clipboard may be unavailable on non-HTTPS LAN origins; select fallback
    }
  };

  const handleJoinSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = codeInput.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (cleaned.length < 6) return;
    const tokenToUse = cleaned === initialJoinCode ? initialJoinToken : undefined;
    onJoinSession(cleaned, tokenToUse);
  };

  // 1) Host is waiting for peer (or approving incoming peer)
  if (phase === 'waiting-peer' && sessionCode) {
    const formattedCode = `${sessionCode.slice(0, 3)} ${sessionCode.slice(3)}`;
    const mins = remainingSeconds !== null ? Math.floor(remainingSeconds / 60) : null;
    const secs = remainingSeconds !== null ? remainingSeconds % 60 : null;

    return (
      <div className="pairing-stack">
        {pendingRequest ? (
          <div className="approval-panel" role="region" aria-label="Persetujuan perangkat masuk">
            <div className="approval-header">
              <div className="status-icon-wrap" data-state="pending">
                <DeviceKindIcon kind={pendingRequest.device.kind} size={22} />
              </div>
              <div>
                <h2 className="approval-title">
                  {pendingRequest.device.name} ingin terhubung
                </h2>
                <p className="approval-sub">
                  {pendingRequest.usedQrToken
                    ? 'Bergabung melalui tautan QR sekali pakai'
                    : 'Bergabung dengan mengetik kode sesi manual'}
                </p>
              </div>
            </div>

            <div className="sas-box">
              <span className="sas-label">Pastikan kode verifikasi cocok di kedua layar</span>
              <span className="sas-code tabular">{pendingRequest.verificationCode}</span>
            </div>

            <div className="approval-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onApprovePeer(pendingRequest.peerId)}
              >
                <CheckIcon size={17} />
                Izinkan Terhubung
              </button>
              <button
                type="button"
                className="btn btn-danger-ghost"
                onClick={() => onRejectPeer(pendingRequest.peerId)}
              >
                <CloseIcon size={17} />
                Tolak
              </button>
            </div>
          </div>
        ) : (
          <div className="session-code-block">
            {qrDataUrl && (
              <div className="qr-frame">
                <img
                  src={qrDataUrl}
                  alt={`Kode QR untuk bergabung ke sesi ${sessionCode}`}
                  width={176}
                  height={176}
                />
              </div>
            )}

            <div>
              <div className="session-code-display" aria-label={`Kode sesi ${sessionCode}`}>
                {formattedCode}
              </div>
              <p className="hint-text" style={{ marginTop: 4 }}>
                Pindai QR dari kamera HP di Wi-Fi yang sama, atau buka halaman ini di HP lalu
                masukkan kode di atas.
                {mins !== null && secs !== null && (
                  <>
                    {' '}
                    Berlaku{' '}
                    <strong className="tabular">
                      {mins}:{String(secs).padStart(2, '0')}
                    </strong>
                    .
                  </>
                )}
              </p>
            </div>

            <div className="code-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => copyText(shareUrl, 'link')}
              >
                {copiedType === 'link' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
                {copiedType === 'link' ? 'Tautan Disalin' : 'Salin Tautan'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => copyText(sessionCode, 'code')}
              >
                {copiedType === 'code' ? <CheckIcon size={15} /> : <QrIcon size={15} />}
                {copiedType === 'code' ? 'Kode Disalin' : 'Salin Kode'}
              </button>
            </div>

            {originOptions.length > 1 && (
              <div className="lan-select-row">
                <label htmlFor={originSelectId} className="field-label">
                  Alamat jaringan untuk QR (pilih IP Wi-Fi laptop agar bisa dibuka dari HP)
                </label>
                <select
                  id={originSelectId}
                  className="lan-select"
                  value={selectedOrigin}
                  onChange={(e) => setSelectedOrigin(e.target.value)}
                >
                  {originOptions.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // 2) Guest is waiting for host approval
  if (phase === 'awaiting-approval' && guestPendingInfo) {
    return (
      <div className="pairing-stack">
        <div className="approval-panel">
          <div className="approval-header">
            <div className="status-icon-wrap" data-state="pending">
              <ShieldCheckIcon size={22} />
            </div>
            <div>
              <h2 className="approval-title">
                Menunggu persetujuan {guestPendingInfo.hostDevice.name}
              </h2>
              <p className="approval-sub">
                Periksa kode verifikasi di layar perangkat tujuan lalu pilih{' '}
                <strong>Izinkan Terhubung</strong>.
              </p>
            </div>
          </div>

          <div className="sas-box">
            <span className="sas-label">Kode verifikasi perangkat Anda</span>
            <span className="sas-code tabular">{guestPendingInfo.verificationCode}</span>
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-full"
            onClick={onCancelPending}
          >
            Batalkan Permintaan
          </button>
        </div>
      </div>
    );
  }

  // 3) Connecting P2P
  if (phase === 'connecting-p2p') {
    return (
      <div className="session-code-block">
        <p className="dropzone-title">Membentuk koneksi P2P terenkripsi…</p>
        <p className="hint-text">
          Browser sedang menukar jalur WebRTC langsung antar perangkat. Mohon tunggu sebentar.
        </p>
      </div>
    );
  }

  // 4) Idle: Choose Create or Join session
  return (
    <div className="pairing-stack">
      <div>
        <label htmlFor={deviceInputId} className="field-label">
          Nama perangkat ini
        </label>
        <input
          id={deviceInputId}
          type="text"
          maxLength={48}
          className="text-input"
          value={deviceName}
          onChange={(e) => onDeviceNameChange(e.target.value)}
          placeholder="Contoh: Laptop Kerja atau HP Utama"
        />
      </div>

      <div className="mode-tabs" role="tablist" aria-label="Mode pairing perangkat">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'create'}
          className="mode-tab"
          onClick={() => setMode('create')}
        >
          Mulai Sesi Baru
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'join'}
          className="mode-tab"
          onClick={() => setMode('join')}
        >
          Gabung dengan Kode
        </button>
      </div>

      {mode === 'create' ? (
        <div className="pairing-stack">
          <p className="hint-text">
            Buat kode sesi sementara dan QR untuk menghubungkan laptop dan HP. Sesi dikunci
            maksimal 2 perangkat dan hanya aktif setelah Anda menyetujui perangkat lawan.
          </p>
          <button
            type="button"
            className="btn btn-primary btn-full"
            disabled={!signalOnline}
            onClick={onCreateSession}
          >
            <QrIcon size={18} />
            Mulai Sesi Berbagi
          </button>
        </div>
      ) : (
        <form className="pairing-stack" onSubmit={handleJoinSubmit}>
          <div>
            <label htmlFor={codeInputId} className="field-label">
              Kode sesi 6 karakter
            </label>
            <input
              id={codeInputId}
              type="text"
              inputMode="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={7}
              className="text-input code-input"
              placeholder="ABC DEF"
              value={codeInput}
              onChange={(e) =>
                setCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
              }
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-full"
            disabled={!signalOnline || codeInput.replace(/[^A-Z0-9]/g, '').length < 6}
          >
            Hubungkan ke Sesi
          </button>
        </form>
      )}
    </div>
  );
}
