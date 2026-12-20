import { useEffect, useId, useRef } from 'react';
import { DownloadIcon, FileIcon } from './Icons';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  description: string;
  fileNames?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

const MAX_PREVIEW_FILES = 4;

export function ConfirmDialog({
  open,
  title,
  subtitle,
  description,
  fileNames = [],
  confirmLabel = 'Ya',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.returnValue = '';
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.returnValue = '';
      dialog.close();
    }
  }, [open]);

  // Fallback for browsers without native <dialog closedby="any"> support (e.g. Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event) && dialog.open) {
        dialog.returnValue = '';
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const result = dialog.returnValue;
    dialog.returnValue = '';

    if (result === 'confirm') {
      onConfirm();
    } else {
      onCancel();
    }
  };

  const previewNames = fileNames.slice(0, MAX_PREVIEW_FILES);
  const hiddenCount = Math.max(0, fileNames.length - previewNames.length);

  return (
    <dialog
      ref={dialogRef}
      className="receive-dialog confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={handleClose}
    >
      <form method="dialog" className="confirm-form">
        <div className="dialog-header">
          <h1 id={titleId} className="dialog-title">
            {title}
          </h1>
          {subtitle && <p className="dialog-subtitle tabular">{subtitle}</p>}
        </div>

        <div className="dialog-body">
          <p id={descId} className="confirm-copy">
            {description}
          </p>

          {previewNames.length > 0 && (
            <ul className="confirm-file-list" aria-label="Daftar file yang akan diunduh">
              {previewNames.map((name, idx) => (
                <li key={`${name}-${idx}`} className="confirm-file-item">
                  <FileIcon size={14} className="confirm-file-icon" />
                  <span className="confirm-file-name" title={name}>
                    {name}
                  </span>
                </li>
              ))}
              {hiddenCount > 0 && (
                <li className="confirm-file-more">+{hiddenCount} file lainnya</li>
              )}
            </ul>
          )}
        </div>

        <div className="dialog-footer">
          <button
            type="submit"
            value="cancel"
            className="btn btn-glass btn-sm"
            autoFocus
          >
            {cancelLabel}
          </button>
          <button
            type="submit"
            value="confirm"
            className="btn btn-solar btn-sm"
          >
            <DownloadIcon size={15} />
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
