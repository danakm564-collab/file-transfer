import { hasStorage } from '../services/localVault';
import type { FileTransferItem } from '../../../shared/types';
import { formatBytes, formatEta, formatSpeed } from '../services/fileTransfer';
import { ArrowDownLeftIcon, ArrowUpRightIcon, CheckIcon, CloseIcon, DownloadIcon } from './Icons';

interface TransferProgressProps {
  items: FileTransferItem[];
  bulkDownloading?: { current: number; total: number } | null;
  onCancel: (transferId: string) => void;
  onDownload: (transferId: string) => void;
  onDownloadAll: () => void;
  onRemove: (transferId: string) => void;
}

export function TransferProgress({
  items,
  bulkDownloading = null,
  onCancel,
  onDownload,
  onDownloadAll,
  onRemove,
}: TransferProgressProps) {
  if (items.length === 0) {
    return null;
  }

  const downloadableItems = items.filter(
    (item) =>
      item.direction === 'receive' && item.status === 'completed' && Boolean(item.downloadUrl),
  );
  const allDownloaded =
    downloadableItems.length > 0 && downloadableItems.every((item) => Boolean(item.downloaded));

  return (
    <section className="transfer-section" aria-labelledby="transfer-section-title">
      <div className="transfer-section-head">
        <h2 id="transfer-section-title" className="transfer-section-title">
          Transfer ({items.length})
        </h2>

        {downloadableItems.length > 0 && (
          <button
            type="button"
            className={`btn btn-sm ${allDownloaded ? 'btn-downloaded' : 'btn-glass'}`}
            disabled={Boolean(bulkDownloading)}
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
                Semua Terunduh
              </>
            ) : (
              <>
                <DownloadIcon size={15} />
                Unduh Semua ({downloadableItems.length})
              </>
            )}
          </button>
        )}
      </div>

      <ul className="transfer-list">
        {items.map((item) => {
          const isSending = item.direction === 'send';
          const isActive = item.status === 'transferring';
          const isOffered = item.status === 'offered';
          const isCompleted = item.status === 'completed';
          const isStopped =
            item.status === 'cancelled' || item.status === 'rejected' || item.status === 'error';

          const progressLabel = `${isSending ? 'Mengirim' : 'Menerima'} ${item.name}`;

          return (
            <li key={item.id} className="transfer-row">
              <div className="transfer-top">
                <div className="transfer-file-info">
                  <div className="transfer-dir-icon" title={isSending ? 'Mengirim' : 'Menerima'}>
                    {isSending ? <ArrowUpRightIcon size={17} /> : <ArrowDownLeftIcon size={17} />}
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
                    </div>
                    {isActive && (
                      <div className="transfer-telemetry tabular">
                        <span>
                          {item.speedBytesPerSec > 0
                            ? formatSpeed(item.speedBytesPerSec)
                            : 'Menghitung…'}
                        </span>
                        {item.etaSeconds !== null && item.speedBytesPerSec > 0 && (
                          <>
                            <span className="telemetry-sep" aria-hidden="true">
                              ·
                            </span>
                            <span>{formatEta(item.etaSeconds)}</span>
                          </>
                        )}
                      </div>
                    )}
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

              <div className="transfer-bottom">
                <span
                  className="transfer-status-text"
                  data-tone={isCompleted ? 'success' : isStopped ? 'danger' : 'neutral'}
                >
                  {statusText(item)}
                </span>

                <div className="transfer-btn-group">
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
                      className={`btn btn-sm ${item.downloaded ? 'btn-downloaded' : 'obsidian-btn'}`}
                      disabled={Boolean(bulkDownloading)}
                      onClick={() => onDownload(item.id)}
                      title={
                        item.downloaded
                          ? 'Sudah terunduh — klik untuk unduh ulang'
                          : `Unduh ${item.name}`
                      }
                    >
                      {item.downloaded ? (
                        <>
                          <CheckIcon size={15} />
                          Terunduh
                        </>
                      ) : (
                        <>
                          <DownloadIcon size={15} />
                          Unduh
                        </>
                      )}
                    </button>
                  )}

                  {(isCompleted || isStopped) && (
                    <button
                      type="button"
                      className="btn btn-glass btn-sm"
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
      return item.direction === 'send' ? 'Menunggu penerima' : 'Menunggu persetujuan';
    case 'transferring':
      return item.direction === 'send' ? 'Mengirim' : 'Menerima';
    case 'completed':
      return item.direction === 'send'
        ? 'Terkirim'
        : item.downloaded
          ? 'Unduhan dimulai'
          : hasStorage()
            ? 'Di Local Vault'
            : 'Siap diunduh';
    case 'rejected':
      return item.errorMessage || 'Ditolak';
    case 'cancelled':
      return item.errorMessage || 'Dibatalkan';
    case 'error':
      return item.errorMessage || 'Gagal mengirim';
  }
}
