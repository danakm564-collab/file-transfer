import type { FileTransferItem } from '../../../shared/types';
import { formatBytes, formatEta, formatSpeed } from '../services/fileTransfer';
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  CloseIcon,
  DownloadIcon,
} from './Icons';

interface TransferProgressProps {
  items: FileTransferItem[];
  onCancel: (transferId: string) => void;
  onDownload: (transferId: string) => void;
  onRemove: (transferId: string) => void;
}

export function TransferProgress({
  items,
  onCancel,
  onDownload,
  onRemove,
}: TransferProgressProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="transfer-section-title">
      <div className="section-header-row">
        <h2 id="transfer-section-title" className="section-title">
          Transfer File ({items.length})
        </h2>
      </div>

      <ul className="transfer-list">
        {items.map((item) => {
          const isSending = item.direction === 'send';
          const isActive = item.status === 'transferring';
          const isOffered = item.status === 'offered';
          const isCompleted = item.status === 'completed';
          const isStopped =
            item.status === 'cancelled' ||
            item.status === 'rejected' ||
            item.status === 'error';

          const progressLabel = `${isSending ? 'Mengirim' : 'Menerima'} ${item.name}`;

          return (
            <li key={item.id} className="transfer-item">
              <div className="transfer-top">
                <div className="transfer-file-info">
                  <div className="transfer-dir-icon" title={isSending ? 'Mengirim' : 'Menerima'}>
                    {isSending ? (
                      <ArrowUpRightIcon size={17} />
                    ) : (
                      <ArrowDownLeftIcon size={17} />
                    )}
                  </div>
                  <div className="transfer-name-wrap">
                    <div className="transfer-name" title={item.name}>
                      {item.name}
                    </div>
                    <div className="transfer-meta tabular">
                      <span>
                        {isActive
                          ? `${formatBytes(item.transferredBytes)} / ${formatBytes(item.size)}`
                          : formatBytes(item.size)}
                      </span>
                      {isActive && item.speedBytesPerSec > 0 && (
                        <span>{formatSpeed(item.speedBytesPerSec)}</span>
                      )}
                      {isActive && item.etaSeconds !== null && (
                        <span>Sisa {formatEta(item.etaSeconds)}</span>
                      )}
                    </div>
                  </div>
                </div>

                <span className="transfer-percent tabular">
                  {isOffered ? 'Menunggu' : `${item.progress}%`}
                </span>
              </div>

              <progress
                className="transfer-progress"
                data-status={item.status}
                max={100}
                value={isOffered ? 0 : item.progress}
                aria-label={progressLabel}
              />

              <div className="transfer-actions">
                <span
                  className="status-badge"
                  data-tone={
                    isCompleted ? 'success' : isStopped ? 'danger' : 'neutral'
                  }
                >
                  {statusText(item)}
                </span>

                <div style={{ display: 'flex', gap: '8px' }}>
                  {(isActive || isOffered) && (
                    <button
                      type="button"
                      className="btn btn-danger-ghost btn-sm"
                      onClick={() => onCancel(item.id)}
                    >
                      Batalkan
                    </button>
                  )}

                  {isCompleted && !isSending && item.downloadUrl && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => onDownload(item.id)}
                    >
                      <DownloadIcon size={15} />
                      Simpan File
                    </button>
                  )}

                  {(isCompleted || isStopped) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onRemove(item.id)}
                      aria-label={`Hapus ${item.name} dari daftar`}
                    >
                      <CloseIcon size={15} />
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function statusText(item: FileTransferItem): string {
  switch (item.status) {
    case 'offered':
      return item.direction === 'send'
        ? 'Menunggu konfirmasi penerima…'
        : 'Menunggu persetujuan Anda…';
    case 'transferring':
      return item.direction === 'send' ? 'Mengirim langsung via P2P…' : 'Menerima langsung via P2P…';
    case 'completed':
      return item.direction === 'send' ? 'Terkirim' : 'Siap disimpan ke perangkat';
    case 'rejected':
      return item.errorMessage || 'Ditolak oleh penerima';
    case 'cancelled':
      return item.errorMessage || 'Transfer dibatalkan';
    case 'error':
      return item.errorMessage || 'Terjadi kesalahan transfer';
  }
}
