import { useEffect, useId, useRef } from 'react';
import type { FileOfferPayload } from '../../../shared/types';
import { formatBytes } from '../services/fileTransfer';
import { CheckIcon, CloseIcon, FileIcon } from './Icons';

interface ReceiveModalProps {
  offers: FileOfferPayload[];
  peerName: string;
  open: boolean;
  onDismiss: () => void;
  onAccept: (transferId: string) => void;
  onAcceptAll: () => void;
  onReject: (transferId: string) => void;
}

export function ReceiveModal({
  offers,
  peerName,
  open,
  onDismiss,
  onAccept,
  onAcceptAll,
  onReject,
}: ReceiveModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const shouldBeOpen = open && offers.length > 0;
    if (shouldBeOpen && !dialog.open) {
      dialog.showModal();
    } else if (!shouldBeOpen && dialog.open) {
      dialog.close();
    }
  }, [open, offers.length]);

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    onDismiss();
  };

  const totalSize = offers.reduce((acc, offer) => acc + offer.size, 0);

  return (
    <dialog
      ref={dialogRef}
      className="receive-dialog"
      aria-labelledby={titleId}
      onClose={handleClose}
    >
      <div className="dialog-header">
        <h1 id={titleId} className="dialog-title">
          {offers.length === 1 ? 'Terima file masuk?' : `Terima ${offers.length} file masuk?`}
        </h1>
        <p className="dialog-subtitle tabular">
          Dari <strong>{peerName}</strong> · {formatBytes(totalSize)}
        </p>
      </div>

      <div className="dialog-body">
        {offers.map((offer, index) => (
          <div key={offer.transferId} className="offer-row">
            <div className="offer-info">
              <div className="transfer-dir-icon">
                <FileIcon size={18} />
              </div>
              <div className="transfer-name-wrap">
                <div className="transfer-name" title={offer.name}>
                  {offer.name}
                </div>
                <div className="transfer-meta tabular">
                  <span>{formatBytes(offer.size)}</span>
                  <span className="telemetry-sep" aria-hidden="true">·</span>
                  <span>{offer.mimeType}</span>
                </div>
              </div>
            </div>

            <div className="offer-buttons">
              <button
                type="button"
                className="btn obsidian-btn btn-sm"
                autoFocus={index === 0}
                onClick={() => onAccept(offer.transferId)}
              >
                <CheckIcon size={15} />
                Terima
              </button>
              <button
                type="button"
                className="btn btn-danger-ghost btn-sm"
                onClick={() => onReject(offer.transferId)}
              >
                <CloseIcon size={15} />
                Tolak
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="dialog-footer">
        <button
          type="button"
          className="btn btn-glass btn-sm"
          onClick={() => dialogRef.current?.close()}
        >
          Nanti
        </button>
        {offers.length > 1 && (
          <button
            type="button"
            className="btn btn-solar btn-sm"
            onClick={onAcceptAll}
          >
            <CheckIcon size={15} />
            Terima Semua ({offers.length})
          </button>
        )}
      </div>
    </dialog>
  );
}
