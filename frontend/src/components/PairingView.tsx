import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import QRCode from 'qrcode';
import type { DeviceInfo, PendingPeerRequest, SessionPhase } from '../../../shared/types';
import {
  ArrowRightIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DeviceKindIcon,
  LinkIcon,
  QrIcon,
  ShieldCheckIcon,
  UploadCloudIcon,
} from './Icons';

export interface PairingStateResult {
  codeInput: string;
  setCodeInput: (v: string) => void;
  qrDataUrl: string;
  originOptions: string[];
  selectedOrigin: string;
  setSelectedOrigin: (v: string) => void;
  shareUrl: string;
  copiedType: 'link' | 'code' | null;
  remainingText: string | null;
  copyText: (value: string, type: 'link' | 'code') => Promise<void>;
  handleJoinSubmit: (event: FormEvent) => void;
}

export function usePairingState(params: {
  phase: SessionPhase;
  sessionCode: string | null;
  joinToken: string | null;
  expiresAt: number | null;
  lanUrls: string[];
  initialJoinCode: string;
  initialJoinToken?: string;
  onJoinSession: (code: string, token?: string) => void;
}): PairingStateResult {
  const {
    phase,
    sessionCode,
    joinToken,
    expiresAt,
    lanUrls,
    initialJoinCode,
    initialJoinToken,
    onJoinSession,
  } = params;

  const [codeInput, setCodeInput] = useState(initialJoinCode);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [selectedOrigin, setSelectedOrigin] = useState('');
  const [copiedType, setCopiedType] = useState<'link' | 'code' | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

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
    const qp = new URLSearchParams({ join: sessionCode });
    if (joinToken) qp.set('token', joinToken);
    return `${base}/?${qp.toString()}`;
  }, [selectedOrigin, sessionCode, joinToken]);

  useEffect(() => {
    let active = true;
    if (!shareUrl) {
      setQrDataUrl('');
      return;
    }

    QRCode.toDataURL(shareUrl, {
      width: 384,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#151413',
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

  const remainingText = useMemo(() => {
    if (remainingSeconds === null) return null;
    const mins = Math.floor(remainingSeconds / 60);
    const secs = remainingSeconds % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }, [remainingSeconds]);

  const copyText = async (value: string, type: 'link' | 'code') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedType(type);
      window.setTimeout(() => setCopiedType(null), 1800);
    } catch {
      // Clipboard may be unavailable on non-HTTPS LAN origins
    }
  };

  const handleJoinSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = codeInput
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
    if (cleaned.length < 6) return;
    const tokenToUse = cleaned === initialJoinCode ? initialJoinToken : undefined;
    onJoinSession(cleaned, tokenToUse);
  };

  return {
    codeInput,
    setCodeInput,
    qrDataUrl,
    originOptions,
    selectedOrigin,
    setSelectedOrigin,
    shareUrl,
    copiedType,
    remainingText,
    copyText,
    handleJoinSubmit,
  };
}

interface PairingLeftProps {
  modeSwitch?: ReactNode;
  phase: SessionPhase;
  signalOnline: boolean;
  pendingRequest: PendingPeerRequest | null;
  guestPendingInfo: {
    code: string;
    verificationCode: string;
    hostDevice: DeviceInfo;
  } | null;
  pairing: PairingStateResult;
  onCreateSession: () => void;
  onApprovePeer: (peerId: string) => void;
  onRejectPeer: (peerId: string) => void;
  onCancelPending: () => void;
}

export function PairingLeftSheet({
  modeSwitch,
  phase,
  signalOnline,
  pendingRequest,
  guestPendingInfo,
  pairing,
  onCreateSession,
  onApprovePeer,
  onRejectPeer,
  onCancelPending,
}: PairingLeftProps) {
  const codeInputId = useId();
  const originSelectId = useId();

  // Host approving incoming device
  if (phase === 'waiting-peer' && pendingRequest) {
    return (
      <div className="glass-card" role="region" aria-label="Persetujuan perangkat masuk">
        <div className="approval-stack">
          <div className="approval-peer">
            <div className="peer-badge-icon">
              <DeviceKindIcon kind={pendingRequest.device.kind} size={23} />
            </div>
            <div>
              <h2 className="section-heading">{pendingRequest.device.name}</h2>
              <p className="quiet-copy">
                {pendingRequest.usedQrToken ? 'Via tautan QR' : 'Via kode manual'} · cocokkan 4
                digit
              </p>
            </div>
          </div>

          <div className="sas-strip">
            <span className="sas-label">Kode verifikasi</span>
            <span className="sas-digits tabular">{pendingRequest.verificationCode}</span>
          </div>
        </div>

        <div className="approval-actions">
          <button
            type="button"
            className="btn obsidian-btn"
            onClick={() => onApprovePeer(pendingRequest.peerId)}
          >
            <CheckIcon size={17} />
            Izinkan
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
    );
  }

  // Host waiting for peer
  if (phase === 'waiting-peer') {
    return (
      <div className="glass-card">
        <div>
          <h2 className="hero-display">
            Pindai QR
            <span className="hero-display-muted">dari perangkat lain</span>
          </h2>
          {pairing.remainingText && (
            <p className="quiet-copy tabular">Sesi berlaku {pairing.remainingText}</p>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {pairing.originOptions.length > 1 && (
            <div className="lan-select-block">
              <label htmlFor={originSelectId} className="field-label">
                Alamat jaringan QR
              </label>
              <select
                id={originSelectId}
                className="lan-select"
                value={pairing.selectedOrigin}
                onChange={(e) => pairing.setSelectedOrigin(e.target.value)}
              >
                {pairing.originOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="code-actions">
            <button
              type="button"
              className="btn obsidian-btn btn-sm"
              onClick={() => pairing.copyText(pairing.shareUrl, 'link')}
            >
              {pairing.copiedType === 'link' ? <CheckIcon size={15} /> : <LinkIcon size={15} />}
              {pairing.copiedType === 'link' ? 'Disalin' : 'Salin Tautan'}
            </button>
            <button
              type="button"
              className="btn btn-glass btn-sm"
              onClick={() => onCancelPending()}
            >
              Tutup Sesi
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Guest awaiting host approval
  if (phase === 'awaiting-approval' && guestPendingInfo) {
    return (
      <div className="glass-card">
        <div className="approval-stack">
          <div>
            <h2 className="section-heading">{guestPendingInfo.hostDevice.name}</h2>
            <p className="quiet-copy">Cocokkan kode di bawah lalu pilih Izinkan di layar tujuan</p>
          </div>
          <div className="sas-strip">
            <span className="sas-label">Kode verifikasi</span>
            <span className="sas-digits tabular">{guestPendingInfo.verificationCode}</span>
          </div>
        </div>

        <button type="button" className="btn btn-glass btn-full" onClick={onCancelPending}>
          Batalkan
        </button>
      </div>
    );
  }

  // Connecting P2P
  if (phase === 'connecting-p2p') {
    return (
      <div className="glass-card">
        <div>
          <h2 className="hero-display">
            Menyambungkan
            <span className="hero-display-muted">jalur terenkripsi…</span>
          </h2>
        </div>
        <button type="button" className="btn btn-glass btn-full" onClick={onCancelPending}>
          Batalkan
        </button>
      </div>
    );
  }

  // Idle: Direct 1-click Create + Inline Pill Join Code (no eyebrow/kicker above heading)
  const cleanCodeLen = pairing.codeInput.replace(/[^A-Z0-9]/g, '').length;

  return (
    <div className="glass-card">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        {modeSwitch}
        <h2 className="hero-display">
          Kirim cepat
          <span className="hero-display-muted">antar perangkat</span>
        </h2>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <button
          type="button"
          className="btn obsidian-btn btn-full"
          disabled={!signalOnline}
          onClick={onCreateSession}
        >
          <QrIcon size={18} />
          Mulai Sesi Berbagi
          <ArrowRightIcon size={17} />
        </button>

        <hr className="divider-hairline" />

        <form className="join-pill-form" onSubmit={pairing.handleJoinSubmit}>
          <span className="pill-lead-icon" aria-hidden="true">
            <LinkIcon size={16} />
          </span>
          <label htmlFor={codeInputId} className="sr-only">
            Gabung dengan kode sesi 6 karakter
          </label>
          <input
            id={codeInputId}
            type="text"
            inputMode="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={7}
            className="join-pill-input"
            placeholder="Kode 6 karakter"
            value={pairing.codeInput}
            onChange={(e) =>
              pairing.setCodeInput(
                e.target.value
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, '')
                  .slice(0, 6),
              )
            }
          />
          <button
            type="submit"
            className="pill-submit-circle"
            disabled={!signalOnline || cleanCodeLen < 6}
            aria-label="Hubungkan ke sesi"
          >
            <ArrowRightIcon size={17} />
          </button>
        </form>
      </div>
    </div>
  );
}

interface PairingRightProps {
  phase: SessionPhase;
  sessionCode: string | null;
  hasPendingApproval: boolean;
  pairing: PairingStateResult;
}

export function PairingRightSlate({
  phase,
  sessionCode,
  hasPendingApproval,
  pairing,
}: PairingRightProps) {
  // Active waiting QR & big spaced code
  if (phase === 'waiting-peer' && sessionCode) {
    const formattedCode = `${sessionCode.slice(0, 3)} ${sessionCode.slice(3)}`;

    return (
      <section
        className="porcelain-slate"
        data-mobile-first={!hasPendingApproval}
        aria-label="Kode dan QR sesi"
      >
        <div className="qr-slate-header">
          <div>
            <div className="session-code-hero" aria-label={`Kode sesi ${sessionCode}`}>
              {formattedCode}
            </div>
            <p className="quiet-copy">Pindai QR dari HP atau ketik kode di perangkat tujuan</p>
          </div>
          {pairing.remainingText && (
            <span className="timer-chip tabular">Berlaku {pairing.remainingText}</span>
          )}
        </div>

        <div className="qr-stage">
          {pairing.qrDataUrl && (
            <div className="qr-frame">
              <img
                src={pairing.qrDataUrl}
                alt={`Kode QR sesi ${sessionCode}`}
                width={192}
                height={192}
              />
            </div>
          )}

          <div className="qr-side-info">
            <h3 className="section-heading">Siap dipindai</h3>
            <p className="quiet-copy">
              Sesi terkunci hanya untuk 2 perangkat setelah Anda menyetujui kode 4 digit.
            </p>
            <div className="code-actions">
              <button
                type="button"
                className="btn obsidian-btn btn-sm"
                onClick={() => pairing.copyText(pairing.shareUrl, 'link')}
              >
                {pairing.copiedType === 'link' ? <CheckIcon size={15} /> : <LinkIcon size={15} />}
                {pairing.copiedType === 'link' ? 'Tautan Disalin' : 'Salin Tautan'}
              </button>
              <button
                type="button"
                className="btn btn-glass btn-sm"
                onClick={() => pairing.copyText(sessionCode, 'code')}
              >
                {pairing.copiedType === 'code' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
                {pairing.copiedType === 'code' ? 'Kode Disalin' : 'Salin Kode'}
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  if (phase === 'awaiting-approval' || phase === 'connecting-p2p') {
    return (
      <section className="porcelain-slate" aria-label="Status penyambungan">
        <div className="idle-slate-body">
          <div className="idle-stage-hero">
            <div className="idle-hero-copy">
              <h3 className="section-heading">
                {phase === 'awaiting-approval'
                  ? 'Menunggu izin dari perangkat host'
                  : 'Membuka 4 jalur WebRTC paralel…'}
              </h3>
              <p className="quiet-copy">Area pilih & jatuhkan file akan muncul otomatis</p>
            </div>
          </div>

          <div className="idle-optical-strip" aria-hidden="true">
            <div className="idle-optical-disc" />
            <div className="idle-optical-veil" />
            <span className="idle-optical-caption">Enkripsi DTLS aktif antar browser</span>
          </div>
        </div>
      </section>
    );
  }

  // Idle desktop slate — zero nested cards, optical glass refraction strip echoing user reference
  return (
    <section
      className="porcelain-slate"
      data-idle-desktop-only="true"
      aria-label="Ringkasan alur berbagi"
    >
      <div className="idle-slate-body">
        <div className="idle-stage-hero">
          <div className="idle-hero-copy">
            <h3 className="section-heading">Tanpa unggah ke server</h3>
            <p className="quiet-copy">
              Kirim langsung tanpa akun. File yang diterima tersimpan di browser jika penyimpanan
              lokal tersedia.
            </p>
          </div>
        </div>

        <div className="idle-optical-strip">
          <div className="idle-optical-disc" aria-hidden="true" />
          <div className="idle-optical-veil" aria-hidden="true" />
          <span className="idle-optical-caption">
            Mulai sesi untuk menampilkan QR, lalu jatuhkan foto, video, atau dokumen.
          </span>
        </div>

        <ul className="idle-flow-list">
          <li className="idle-flow-item">
            <span className="idle-flow-title">
              <span className="idle-flow-icon">
                <QrIcon size={16} />
              </span>
              Pindai QR / Kode
            </span>
            <span className="idle-flow-note">Laptop & HP terhubung instan</span>
          </li>
          <li className="idle-flow-item">
            <span className="idle-flow-title">
              <span className="idle-flow-icon">
                <ShieldCheckIcon size={16} />
              </span>
              Verifikasi 4 Digit
            </span>
            <span className="idle-flow-note">Terkunci hanya 2 perangkat</span>
          </li>
          <li className="idle-flow-item">
            <span className="idle-flow-title">
              <span className="idle-flow-icon">
                <UploadCloudIcon size={16} />
              </span>
              Transfer 4 Jalur
            </span>
            <span className="idle-flow-note">P2P paralel terenkripsi DTLS</span>
          </li>
        </ul>
      </div>
    </section>
  );
}
