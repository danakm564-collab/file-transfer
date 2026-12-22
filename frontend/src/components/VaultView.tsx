import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import QRCode from 'qrcode';
import type { CloudVaultConfig, VaultSessionSummary } from '../../../shared/types';
import { formatBytes, formatEta, formatSpeed } from '../services/fileTransfer';
import { formatRemainingHours } from '../services/vaultClient';
import { FilePicker } from './FilePicker';
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CloudIcon,
  CopyIcon,
  DownloadIcon,
  FileIcon,
  LinkIcon,
  PowerIcon,
  QrIcon,
  ShieldCheckIcon,
  TrashIcon,
  UploadCloudIcon,
} from './Icons';

export interface ActiveVaultUpload {
  localId: string;
  fileId?: string;
  name: string;
  size: number;
  loadedBytes: number;
  progress: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  status: 'reserving' | 'uploading' | 'verifying' | 'error';
  errorMessage?: string;
}

interface VaultLeftProps {
  modeSwitch: ReactNode;
  config: CloudVaultConfig;
  vault: VaultSessionSummary | null;
  busy: boolean;
  lanUrls: string[];
  initialVaultCode: string;
  onCreateVault: (hours: number, deleteAfter: number) => void;
  onOpenVault: (code: string) => void;
}

export function VaultLeftSheet({
  modeSwitch,
  config,
  vault,
  busy,
  lanUrls,
  initialVaultCode,
  onCreateVault,
  onOpenVault,
}: VaultLeftProps) {
  const [ttl, setTtl] = useState<number>();
  const [receipts, setReceipts] = useState(0);
  const hours = Math.min(ttl ?? config.retentionHours, config.retentionHours);
  const [codeInput, setCodeInput] = useState(initialVaultCode);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedType, setCopiedType] = useState<'link' | 'code' | null>(null);
  const [remainingLabel, setRemainingLabel] = useState('');
  const codeInputId = useId();

  const shareBase = useMemo(() => {
    const isLocalhost =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (isLocalhost && lanUrls.length > 0) return lanUrls[0];
    return window.location.origin;
  }, [lanUrls]);

  const shareUrl = useMemo(() => {
    if (!vault) return '';
    return `${shareBase}/?vault=${encodeURIComponent(vault.code)}`;
  }, [shareBase, vault]);

  useEffect(() => {
    let active = true;
    if (!shareUrl) {
      setQrDataUrl('');
      return;
    }

    QRCode.toDataURL(shareUrl, {
      width: 320,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#151413', light: '#ffffff' },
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
    if (!vault) {
      setRemainingLabel('');
      return;
    }
    const tick = () => setRemainingLabel(formatRemainingHours(vault.expiresAt));
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, [vault]);

  const copyText = async (value: string, type: 'link' | 'code') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedType(type);
      window.setTimeout(() => setCopiedType(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleOpenSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = codeInput
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
    if (cleaned.length < 6) return;
    onOpenVault(cleaned);
  };

  // Active Cloud Vault session
  if (vault) {
    const formattedCode = `${vault.code.slice(0, 3)} ${vault.code.slice(3)}`;
    const usedPercent =
      vault.quotaBytes > 0
        ? Math.min(100, Math.round((vault.usedBytes / vault.quotaBytes) * 100))
        : 0;

    return (
      <div className="glass-card">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="qr-slate-header">
            <div>
              <div className="vault-code-compact" aria-label={`Kode ruang ${vault.code}`}>
                {formattedCode}
              </div>
              <p className="quiet-copy tabular">Otomatis terhapus dalam {remainingLabel || '…'}</p>
            </div>
            {qrDataUrl && (
              <div className="qr-frame-compact">
                <img src={qrDataUrl} alt={`QR Code ruang ${vault.code}`} width={92} height={92} />
              </div>
            )}
          </div>

          <div className="quota-block">
            <div className="quota-header tabular">
              <span>
                {formatBytes(vault.usedBytes)} / {formatBytes(vault.quotaBytes)}
              </span>
              <span>Sisa {formatBytes(vault.remainingBytes)}</span>
            </div>
            <progress
              className="transfer-progress"
              data-status={usedPercent >= 95 ? 'error' : 'transferring'}
              max={100}
              value={usedPercent}
              aria-label={`Kuota terpakai ${usedPercent}%`}
            />
          </div>
        </div>

        <div className="code-actions">
          <button
            type="button"
            className="btn obsidian-btn btn-sm"
            onClick={() => copyText(shareUrl, 'link')}
          >
            {copiedType === 'link' ? <CheckIcon size={15} /> : <LinkIcon size={15} />}
            {copiedType === 'link' ? 'Disalin' : 'Salin Tautan'}
          </button>
          <button
            type="button"
            className="btn btn-glass btn-sm"
            onClick={() => copyText(vault.code, 'code')}
          >
            {copiedType === 'code' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
            {copiedType === 'code' ? 'Disalin' : 'Salin Kode'}
          </button>
        </div>
      </div>
    );
  }

  // Idle Cloud Vault view
  const cleanLen = codeInput.replace(/[^A-Z0-9]/g, '').length;
  const quotaMb = Math.round(config.quotaBytes / (1024 * 1024));

  return (
    <div className="glass-card">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        {modeSwitch}
        <h2 className="hero-display">
          Simpan {hours < 1 ? Math.round(hours * 60) + ' menit' : hours + ' jam'}
          <span className="hero-display-muted">kuota {quotaMb} MB</span>
        </h2>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {!config.enabled && (
          <p className="vault-config-note">
            Aktifkan dengan mengisi <code>DATABASE_URL</code> (Neon) dan kredensial{' '}
            <code>R2_*</code> (Cloudflare R2) pada server backend.
          </p>
        )}

        {config.supportsRetention && (
          <div className="ps-fields">
            <label>
              Masa simpan
              <select value={hours} onChange={(e) => setTtl(Number(e.target.value))}>
                {Array.from(new Set([0.25, 1, 6, 24, config.retentionHours]))
                  .filter((h) => h <= config.retentionHours)
                  .map((h) => (
                    <option key={h} value={h}>
                      {h < 1 ? Math.round(h * 60) + ' menit' : h + ' jam'}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Hapus setiap file
              <select value={receipts} onChange={(e) => setReceipts(Number(e.target.value))}>
                <option value={0}>Saat kedaluwarsa</option>
                {Array.from({ length: 32 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    Setelah {i + 1} konfirmasi
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <button
          type="button"
          className="btn obsidian-btn btn-full"
          disabled={!config.enabled || busy}
          onClick={() => onCreateVault(hours, receipts)}
        >
          <CloudIcon size={18} />
          {busy ? 'Menyiapkan Ruang…' : `Buat Ruang ${quotaMb} MB`}
          <ArrowRightIcon size={17} />
        </button>

        <hr className="divider-hairline" />

        <form className="join-pill-form" onSubmit={handleOpenSubmit}>
          <span className="pill-lead-icon" aria-hidden="true">
            <LinkIcon size={16} />
          </span>
          <label htmlFor={codeInputId} className="sr-only">
            Buka kode ruang 6 karakter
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
            placeholder="Buka kode ruang 6 karakter"
            value={codeInput}
            onChange={(e) =>
              setCodeInput(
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
            disabled={!config.enabled || busy || cleanLen < 6}
            aria-label="Buka ruang penyimpanan"
          >
            <ArrowRightIcon size={17} />
          </button>
        </form>
      </div>
    </div>
  );
}

interface VaultDockProps {
  config: CloudVaultConfig;
  vault: VaultSessionSummary | null;
  isOwner: boolean;
  onLeaveOrDelete: () => void;
}

export function VaultDock({ config, vault, isOwner, onLeaveOrDelete }: VaultDockProps) {
  const quotaMb = Math.round(config.quotaBytes / (1024 * 1024));

  return (
    <section className="obsidian-dock" aria-live="polite" aria-label="Status penyimpanan sementara">
      <div className="dock-primary">
        <div className="dock-icon" data-state={vault ? 'connected' : 'idle'}>
          <CloudIcon size={20} />
        </div>
        <div style={{ minWidth: 0 }}>
          <h2 className="dock-title">
            {vault
              ? `Ruang ${vault.code.slice(0, 3)} ${vault.code.slice(3)}`
              : `Cloud R2 · ${quotaMb} MB`}
          </h2>
          <div className="dock-meta tabular">
            {vault
              ? `${vault.files.length} file · Sisa ${formatBytes(vault.remainingBytes)}`
              : `Neon + R2 · Auto-hapus ${config.retentionHours} jam`}
          </div>
        </div>
      </div>

      {vault ? (
        <button type="button" className="btn btn-dock-danger" onClick={onLeaveOrDelete}>
          <PowerIcon size={15} />
          {isOwner ? 'Hapus' : 'Keluar'}
        </button>
      ) : (
        <span className="dock-tag" data-tone={config.enabled ? 'connected' : 'idle'}>
          {config.enabled ? 'R2 Aktif' : 'Belum Set'}
        </span>
      )}
    </section>
  );
}

interface VaultRightProps {
  config: CloudVaultConfig;
  vault: VaultSessionSummary | null;
  uploads: ActiveVaultUpload[];
  downloadingId: string | null;
  downloadedIds: ReadonlySet<string>;
  bulkDownloading: { current: number; total: number } | null;
  deletingId: string | null;
  onFilesSelected: (files: File[]) => void;
  onCancelUpload: (localId: string) => void;
  onDismissUpload: (localId: string) => void;
  onDownloadFile: (fileId: string) => void;
  onDownloadAll: () => void;
  onDeleteFile: (fileId: string) => void;
}

export function VaultRightSlate({
  config,
  vault,
  uploads,
  downloadingId,
  downloadedIds,
  bulkDownloading,
  deletingId,
  onFilesSelected,
  onCancelUpload,
  onDismissUpload,
  onDownloadFile,
  onDownloadAll,
  onDeleteFile,
}: VaultRightProps) {
  const quotaMb = Math.round(config.quotaBytes / (1024 * 1024));

  // Idle desktop explainer slate (hidden on mobile < 900px)
  if (!vault) {
    return (
      <section
        className="porcelain-slate"
        data-idle-desktop-only="true"
        aria-label="Ringkasan Cloud Vault"
      >
        <div className="idle-slate-body">
          <div className="idle-stage-hero">
            <div className="idle-hero-copy">
              <h3 className="section-heading">Tahan refresh & tutup halaman</h3>
              <p className="quiet-copy">
                Kuota {quotaMb} MB per ruang. Tunggu unggahan selesai sebelum menutup browser. Masa
                simpan maksimal {config.retentionHours} jam.
              </p>
            </div>
          </div>

          <div className="idle-optical-strip">
            <div className="idle-optical-disc" aria-hidden="true" />
            <div className="idle-optical-veil" aria-hidden="true" />
            <span className="idle-optical-caption">
              Kirim sekarang, unduh kapan saja lewat kode 6 karakter atau QR hingga{' '}
              {config.retentionHours} jam.
            </span>
          </div>

          <ul className="idle-flow-list">
            <li className="idle-flow-item">
              <span className="idle-flow-title">
                <span className="idle-flow-icon">
                  <CloudIcon size={16} />
                </span>
                Kuota {quotaMb} MB
              </span>
              <span className="idle-flow-note">Upload langsung ke R2</span>
            </li>
            <li className="idle-flow-item">
              <span className="idle-flow-title">
                <span className="idle-flow-icon">
                  <QrIcon size={16} />
                </span>
                Anti-Restart
              </span>
              <span className="idle-flow-note">Tersimpan di Neon Postgres</span>
            </li>
            <li className="idle-flow-item">
              <span className="idle-flow-title">
                <span className="idle-flow-icon">
                  <ShieldCheckIcon size={16} />
                </span>
                Auto-Hapus {config.retentionHours} Jam
              </span>
              <span className="idle-flow-note">Bisa hapus manual kapan saja</span>
            </li>
          </ul>
        </div>
      </section>
    );
  }

  return (
    <section
      className="porcelain-slate"
      data-mobile-first="true"
      aria-label="Area upload dan daftar file ruang sementara"
    >
      <FilePicker disabled={vault.remainingBytes <= 0} onFilesSelected={onFilesSelected} />

      {uploads.length > 0 && (
        <section className="transfer-section" aria-label="Upload sedang berjalan">
          <div className="transfer-section-head">
            <h2 className="transfer-section-title">Mengunggah ({uploads.length})</h2>
          </div>
          <ul className="transfer-list">
            {uploads.map((up) => (
              <li key={up.localId} className="transfer-row">
                <div className="transfer-top">
                  <div className="transfer-file-info">
                    <div className="transfer-dir-icon">
                      <ArrowUpRightIcon size={17} />
                    </div>
                    <div className="transfer-name-wrap">
                      <div className="transfer-name" title={up.name}>
                        {up.name}
                      </div>
                      <div className="transfer-meta tabular">
                        <span>
                          {formatBytes(up.loadedBytes)} / {formatBytes(up.size)}
                        </span>
                      </div>
                      {up.status === 'uploading' && (
                        <div className="transfer-telemetry tabular">
                          <span>
                            {up.speedBytesPerSec > 0
                              ? formatSpeed(up.speedBytesPerSec)
                              : 'Menghitung…'}
                          </span>
                          {up.etaSeconds !== null && up.speedBytesPerSec > 0 && (
                            <>
                              <span className="telemetry-sep" aria-hidden="true">
                                ·
                              </span>
                              <span>{formatEta(up.etaSeconds)}</span>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <span className="transfer-percent tabular">
                    {up.status === 'verifying' ? 'Verifikasi' : `${up.progress}%`}
                  </span>
                </div>

                <progress
                  className="transfer-progress"
                  data-status={up.status === 'error' ? 'error' : 'transferring'}
                  max={100}
                  value={up.progress}
                  aria-label={`Mengunggah ${up.name}`}
                />

                <div className="transfer-bottom">
                  <span
                    className="transfer-status-text"
                    data-tone={up.status === 'error' ? 'danger' : 'neutral'}
                  >
                    {up.status === 'error'
                      ? up.errorMessage || 'Upload gagal'
                      : up.status === 'verifying'
                        ? 'Memverifikasi di Cloudflare R2…'
                        : up.status === 'reserving'
                          ? 'Menyiapkan izin upload…'
                          : 'Mengunggah langsung ke Cloudflare R2…'}
                  </span>

                  {up.status === 'error' ? (
                    <button
                      type="button"
                      className="btn btn-glass btn-sm"
                      onClick={() => onDismissUpload(up.localId)}
                    >
                      Tutup
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-danger-ghost btn-sm"
                      onClick={() => onCancelUpload(up.localId)}
                    >
                      Batalkan
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="transfer-section" aria-labelledby="vault-files-heading">
        <div className="transfer-section-head">
          <h2 id="vault-files-heading" className="transfer-section-title">
            File Tersimpan ({vault.files.length})
          </h2>

          {vault.files.length > 0 &&
            (() => {
              const allDownloaded = vault.files.every((f) => downloadedIds.has(f.id));
              return (
                <button
                  type="button"
                  className={`btn btn-sm ${allDownloaded ? 'btn-downloaded' : 'btn-glass'}`}
                  disabled={Boolean(bulkDownloading) || Boolean(downloadingId)}
                  onClick={onDownloadAll}
                >
                  {bulkDownloading ? (
                    <>
                      <DownloadIcon size={15} />
                      Mengunduh {bulkDownloading.current}/{bulkDownloading.total}…
                    </>
                  ) : allDownloaded ? (
                    <>
                      <CheckIcon size={15} />
                      Semua Unduh lagi
                    </>
                  ) : (
                    <>
                      <DownloadIcon size={15} />
                      Unduh Semua ({vault.files.length})
                    </>
                  )}
                </button>
              );
            })()}
        </div>

        {vault.files.length === 0 ? (
          <div className="vault-empty">
            <UploadCloudIcon size={18} />
            <span>Belum ada file di ruang ini. Pilih file di atas untuk menyimpan sementara.</span>
          </div>
        ) : (
          <ul className="transfer-list">
            {vault.files.map((file) => {
              const isPreparing = downloadingId === file.id;
              const isDownloaded = downloadedIds.has(file.id);

              return (
                <li key={file.id} className="transfer-row">
                  <div className="transfer-top">
                    <div className="transfer-file-info">
                      <div className="transfer-dir-icon">
                        <FileIcon size={17} />
                      </div>
                      <div className="transfer-name-wrap">
                        <div className="transfer-name" title={file.fileName}>
                          {file.fileName}
                        </div>
                        <div className="transfer-meta tabular">
                          <span>{formatBytes(file.sizeBytes)}</span>
                          <span className="telemetry-sep" aria-hidden="true">
                            ·
                          </span>
                          <span>Dari {file.uploadedBy}</span>
                        </div>
                      </div>
                    </div>

                    <div className="transfer-btn-group">
                      <button
                        type="button"
                        className={`btn btn-sm ${
                          isDownloaded && !isPreparing ? 'btn-downloaded' : 'obsidian-btn'
                        }`}
                        disabled={isPreparing || Boolean(bulkDownloading)}
                        onClick={() => onDownloadFile(file.id)}
                        title={
                          isDownloaded
                            ? 'Sudah terunduh — klik untuk unduh ulang'
                            : `Unduh ${file.fileName}`
                        }
                      >
                        {isPreparing ? (
                          <>
                            <DownloadIcon size={15} />
                            Menyiapkan…
                          </>
                        ) : isDownloaded ? (
                          <>
                            <CheckIcon size={15} />
                            Unduh lagi
                          </>
                        ) : (
                          <>
                            <DownloadIcon size={15} />
                            Unduh
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn-glass btn-sm"
                        disabled={deletingId === file.id || Boolean(bulkDownloading)}
                        onClick={() => onDeleteFile(file.id)}
                        aria-label={`Hapus ${file.fileName}`}
                        title="Hapus file dan bebaskan kuota"
                      >
                        <TrashIcon size={15} />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
