import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { extractPastedFiles } from '../services/fileTransfer';
import { UploadCloudIcon } from './Icons';

interface FilePickerProps {
  disabled?: boolean;
  onFilesSelected: (files: File[]) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'file' && type !== 'checkbox' && type !== 'radio' && type !== 'button';
  }
  return false;
}

export function FilePicker({ disabled = false, onFilesSelected }: FilePickerProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [justPastedCount, setJustPastedCount] = useState(0);
  const dragDepthRef = useRef(0);
  const pasteTimerRef = useRef<number | null>(null);
  const onFilesSelectedRef = useRef(onFilesSelected);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inputId = useId();

  onFilesSelectedRef.current = onFilesSelected;

  const isMac = useMemo(
    () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent),
    [],
  );

  useEffect(() => {
    return () => {
      if (pasteTimerRef.current !== null) {
        window.clearTimeout(pasteTimerRef.current);
        pasteTimerRef.current = null;
      }
    };
  }, []);

  // Global Ctrl+V / Cmd+V listener while FilePicker is active (works in both P2P and Cloud 24 Jam)
  useEffect(() => {
    if (disabled) {
      setJustPastedCount(0);
      return;
    }

    const handlePaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
        return;
      }

      const pastedFiles = extractPastedFiles(event.clipboardData);
      if (pastedFiles.length === 0) return;

      event.preventDefault();
      onFilesSelectedRef.current(pastedFiles);

      setJustPastedCount(pastedFiles.length);
      if (pasteTimerRef.current !== null) {
        window.clearTimeout(pasteTimerRef.current);
      }
      pasteTimerRef.current = window.setTimeout(() => {
        setJustPastedCount(0);
        pasteTimerRef.current = null;
      }, 1100);
    };

    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('paste', handlePaste);
    };
  }, [disabled]);

  const emitFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    onFilesSelected(Array.from(list));
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    emitFiles(event.target.files);
  };

  const handleDragEnter = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    if (disabled) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    if (!disabled) {
      event.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (disabled) return;
    emitFiles(event.dataTransfer.files);
  };

  const titleText = isDragging
    ? 'Lepaskan file sekarang'
    : justPastedCount > 0
      ? `${justPastedCount} file ditempel dari clipboard`
      : 'Pilih, jatuhkan, atau tempel file';

  return (
    <label
      htmlFor={inputId}
      className="dropzone"
      data-dragging={isDragging}
      data-pasted={justPastedCount > 0}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        multiple
        disabled={disabled}
        className="file-input-hidden"
        onChange={handleChange}
        aria-label="Pilih, jatuhkan, atau tempel file dengan Ctrl+V untuk dikirim"
      />
      <div className="dropzone-icon">
        <UploadCloudIcon size={25} />
      </div>
      <p className="dropzone-title">{titleText}</p>
      <p className="dropzone-sub">
        Klik, seret file, atau tekan{' '}
        <kbd className="kbd-key">{isMac ? '⌘' : 'Ctrl'}</kbd>
        {' + '}
        <kbd className="kbd-key">V</kbd>
      </p>
    </label>
  );
}
