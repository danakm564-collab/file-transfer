import { useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { UploadCloudIcon } from './Icons';

interface FilePickerProps {
  disabled?: boolean;
  onFilesSelected: (files: File[]) => void;
}

export function FilePicker({ disabled = false, onFilesSelected }: FilePickerProps) {
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inputId = useId();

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

  return (
    <label
      htmlFor={inputId}
      className="dropzone"
      data-dragging={isDragging}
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
        aria-label="Pilih atau jatuhkan file untuk dikirim"
      />
      <div className="dropzone-icon">
        <UploadCloudIcon size={25} />
      </div>
      <p className="dropzone-title">
        {isDragging ? 'Lepaskan file sekarang' : 'Pilih atau jatuhkan file'}
      </p>
      <p className="dropzone-sub">Foto, video, atau dokumen · kirim banyak sekaligus</p>
    </label>
  );
}
