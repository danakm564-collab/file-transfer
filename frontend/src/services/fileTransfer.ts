import { hasStorage, LocalWriter, historyEvent } from './localVault';
import type {
  DataChannelControlMessage,
  FileOfferPayload,
  FileTransferItem,
} from '../../../shared/types';

export const CHUNK_HEADER_BYTES = 8;
const DEFAULT_CHUNK_SIZE = 64 * 1024; // 64 KiB sweet spot on Wi-Fi SCTP (fast loss recovery + low JS overhead)
const MIN_CHUNK_SIZE = 16 * 1024;
const MAX_CHUNK_SIZE = 64 * 1024;
const READ_BLOCK_SIZE = 4 * 1024 * 1024; // 4 MiB sequential read-ahead disk block
const LANE_HIGH_WATER_MARK = 2 * 1024 * 1024; // 2 MiB per parallel RTCPeerConnection lane (up to 8 MiB across 4 lanes)
const LANE_LOW_WATER_MARK = 1 * 1024 * 1024; // 1 MiB per lane wake-up threshold
const COMPACT_BLOB_BYTES = 16 * 1024 * 1024; // 16 MiB intermediate Blob compaction on receiver
const PROGRESS_EMIT_INTERVAL_MS = 100;

export interface LaneCandidate {
  readyState: string;
  bufferedAmount: number;
}

export function selectLeastBufferedLane<T extends LaneCandidate>(
  lanes: readonly T[],
  highWaterMark = LANE_HIGH_WATER_MARK,
): T | null {
  let best: T | null = null;
  let minBuffered = highWaterMark;

  for (const lane of lanes) {
    if (lane.readyState !== 'open') continue;
    if (lane.bufferedAmount < minBuffered) {
      minBuffered = lane.bufferedAmount;
      best = lane;
    }
  }
  return best;
}

export function chooseSafeChunkSize(sctpMaxMessageSize: number): number {
  if (!Number.isFinite(sctpMaxMessageSize) || sctpMaxMessageSize <= 0) {
    return DEFAULT_CHUNK_SIZE;
  }
  const usable = Math.floor(sctpMaxMessageSize) - CHUNK_HEADER_BYTES - 1024;
  return Math.max(MIN_CHUNK_SIZE, Math.min(MAX_CHUNK_SIZE, usable));
}

export function encodeChunkPacket(
  numericId: number,
  chunkSeq: number,
  payload: Uint8Array,
): ArrayBuffer {
  const packet = new Uint8Array(CHUNK_HEADER_BYTES + payload.byteLength);
  const view = new DataView(packet.buffer);
  view.setUint32(0, numericId >>> 0, false);
  view.setUint32(4, chunkSeq >>> 0, false);
  packet.set(payload, CHUNK_HEADER_BYTES);
  return packet.buffer;
}

export function decodeChunkPacket(buffer: ArrayBuffer): {
  numericId: number;
  chunkSeq: number;
  payload: Uint8Array;
} | null {
  if (buffer.byteLength < CHUNK_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  const numericId = view.getUint32(0, false);
  const chunkSeq = view.getUint32(4, false);
  // Zero-copy view directly over payload bytes
  const payload = new Uint8Array(buffer, CHUNK_HEADER_BYTES);
  return { numericId, chunkSeq, payload };
}

/**
 * Reassembles unordered reliable chunks in exact sequence with zero extra byte copies
 * and periodic Blob compaction to keep mobile memory/GC smooth on large transfers.
 */
export class OrderedChunkAssembler {
  private readonly pendingSlots = new Map<number, Uint8Array>();
  private nextContiguousSeq = 0;
  private contiguousChunks: Uint8Array<ArrayBuffer>[] = [];
  private contiguousBytes = 0;
  private compactedBlobs: Blob[] = [];
  public receivedChunks = 0;
  public receivedBytes = 0;

  constructor(
    public readonly totalChunks: number,
    public readonly expectedBytes: number,
    private readonly compactThresholdBytes = COMPACT_BLOB_BYTES,
  ) {}

  public flush?: (blob: Blob, next: number) => void;
  public get next() {
    return this.nextContiguousSeq;
  }

  public addChunk(seq: number, payload: Uint8Array): boolean {
    if (seq < this.nextContiguousSeq || seq >= this.totalChunks || this.pendingSlots.has(seq)) {
      return false;
    }

    this.pendingSlots.set(seq, payload);
    this.receivedChunks += 1;
    this.receivedBytes += payload.byteLength;

    while (this.pendingSlots.has(this.nextContiguousSeq)) {
      const part = this.pendingSlots.get(this.nextContiguousSeq)!;
      this.pendingSlots.delete(this.nextContiguousSeq);
      this.contiguousChunks.push(part as Uint8Array<ArrayBuffer>);
      this.contiguousBytes += part.byteLength;
      this.nextContiguousSeq += 1;

      if (this.contiguousBytes >= this.compactThresholdBytes) {
        const block = new Blob(this.contiguousChunks);
        if (this.flush) this.flush(block, this.nextContiguousSeq);
        else this.compactedBlobs.push(block);
        this.contiguousChunks = [];
        this.contiguousBytes = 0;
      }
    }

    return true;
  }

  public isComplete(): boolean {
    return (
      this.receivedChunks === this.totalChunks &&
      this.nextContiguousSeq === this.totalChunks &&
      this.receivedBytes === this.expectedBytes
    );
  }

  public finalizeBlob(mimeType: string): Blob {
    const parts: BlobPart[] = [...this.compactedBlobs, ...this.contiguousChunks];
    const blob = new Blob(parts, { type: mimeType });
    this.clear();
    return blob;
  }

  public clear(): void {
    this.pendingSlots.clear();
    this.contiguousChunks = [];
    this.compactedBlobs = [];
    this.contiguousBytes = 0;
  }
}

export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\\/]+/g, '_')
    .trim();
  return cleaned.slice(0, 200) || 'file-tanpa-nama';
}

const GENERIC_CLIPBOARD_NAME_RE = /^(image(\.(png|jpe?g|webp|gif|bmp|avif))?|blob)$/i;

function extensionFromMime(mimeType: string): string {
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
    'image/avif': 'avif',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
  };
  return map[mimeType.toLowerCase()] ?? 'bin';
}

function formatClipboardStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export interface ClipboardDataLike {
  items?: ArrayLike<{ kind: string; getAsFile(): File | null }> | null;
  files?: ArrayLike<File> | null;
}

/**
 * Extracts files from a ClipboardEvent (screenshots or files copied from OS file manager),
 * deduplicating items/files and assigning unique timestamped names to generic clipboard images.
 */
export function extractPastedFiles(
  clipboardData: ClipboardDataLike | null | undefined,
  now = new Date(),
): File[] {
  if (!clipboardData) return [];

  const rawFiles: File[] = [];

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) rawFiles.push(file);
    }
  }

  if (rawFiles.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const file = clipboardData.files[i];
      if (file) rawFiles.push(file);
    }
  }

  if (rawFiles.length === 0) return [];

  const stamp = formatClipboardStamp(now);
  let genericCount = 0;

  return rawFiles.map((file) => {
    const trimmed = (file.name || '').trim();
    if (trimmed.length > 0 && !GENERIC_CLIPBOARD_NAME_RE.test(trimmed)) {
      return file;
    }

    genericCount += 1;
    const dotIdx = trimmed.lastIndexOf('.');
    const ext =
      dotIdx > 0 && dotIdx < trimmed.length - 1
        ? trimmed.slice(dotIdx + 1).toLowerCase()
        : extensionFromMime(file.type || '');
    const suffix = genericCount > 1 ? `-${genericCount}` : '';
    const nextName = `tempel-${stamp}${suffix}.${ext}`;

    return new File([file], nextName, {
      type: file.type || 'application/octet-stream',
      lastModified: file.lastModified || now.getTime(),
    });
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/d';
  return `${formatBytes(bytesPerSec)}/d`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 1) return '< 1 dtk';
  if (seconds < 60) return `${Math.ceil(seconds)} dtk`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  return secs > 0 ? `${mins} mnt ${secs} dtk` : `${mins} mnt`;
}

interface OutgoingRecord {
  confirmed?: number;
  startSeq?: number;
  item: FileTransferItem;
  file: File;
  chunkSize: number;
  abortController: AbortController;
  startedAt: number;
  lastEmitAt: number;
  lastSampleBytes: number;
  lastSampleAt: number;
}

interface IncomingRecord {
  writer?: LocalWriter;
  finishing?: boolean;
  retry?: ReturnType<typeof setTimeout>;
  lastChunk?: number;
  item: FileTransferItem;
  offer: FileOfferPayload;
  assembler: OrderedChunkAssembler;
  completeSignaled: boolean;
  blob: Blob | null;
  startedAt: number;
  lastEmitAt: number;
  lastSampleBytes: number;
  lastSampleAt: number;
}

export interface FileTransferCallbacks {
  onTransfersChange: (items: FileTransferItem[]) => void;
  onPendingOffersChange: (offers: FileOfferPayload[]) => void;
  onStatusAnnouncement: (message: string) => void;
}

export class FileTransferManager {
  private controlChannel: RTCDataChannel | null = null;
  private dataChannels: RTCDataChannel[] = [];
  private chunkSize = DEFAULT_CHUNK_SIZE;
  private autoAccept = false;
  private nextNumericId = 1;

  private readonly outgoing = new Map<string, OutgoingRecord>();
  private readonly incoming = new Map<string, IncomingRecord>();
  private readonly incomingByNumericId = new Map<number, IncomingRecord>();
  private readonly pendingOffers = new Map<string, FileOfferPayload>();

  private readonly sendQueue: string[] = [];
  private isPumpingQueue = false;

  constructor(private readonly callbacks: FileTransferCallbacks) {}

  public setAutoAccept(enabled: boolean): void {
    this.autoAccept = enabled;
    if (enabled && this.pendingOffers.size > 0) {
      this.acceptAllOffers();
    }
  }

  public attachChannels(
    controlChannel: RTCDataChannel | null,
    dataChannels: RTCDataChannel[],
    maxMessageSize: number,
  ): void {
    this.controlChannel = controlChannel;
    this.dataChannels = dataChannels;
    if (maxMessageSize > 0) {
      this.chunkSize = chooseSafeChunkSize(maxMessageSize);
    }

    if (!controlChannel || dataChannels.length === 0) {
      for (const rec of this.outgoing.values()) {
        if (rec.item.status === 'transferring' || rec.item.status === 'offered') {
          rec.abortController.abort();
          rec.item.status = 'cancelled';
          rec.item.errorMessage = 'Koneksi P2P terputus.';
        }
      }
      for (const rec of this.incoming.values()) {
        if (rec.item.status === 'transferring' || rec.item.status === 'offered') {
          clearTimeout(rec.retry);
          rec.writer?.abort();
          rec.assembler.clear();
          rec.item.status = 'cancelled';
          rec.item.errorMessage = 'Koneksi P2P terputus.';
        }
      }
      this.pendingOffers.clear();
      this.emitState();
    }
  }

  public offerFiles(files: File[]): void {
    const hasOpenData = this.dataChannels.some((ch) => ch.readyState === 'open');
    if (!this.controlChannel || this.controlChannel.readyState !== 'open' || !hasOpenData) {
      this.callbacks.onStatusAnnouncement('Perangkat belum terhubung untuk mengirim file.');
      return;
    }

    for (const file of files) {
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const numericId = this.nextNumericId++;
      const safeName = sanitizeFileName(file.name);
      const chunkSize = this.chunkSize;
      const totalChunks = file.size === 0 ? 0 : Math.ceil(file.size / chunkSize);

      const offer: FileOfferPayload = {
        transferId: id,
        numericId,
        name: safeName,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        chunkSize,
        totalChunks,
      };

      const item: FileTransferItem = {
        id,
        numericId,
        direction: 'send',
        name: safeName,
        size: file.size,
        mimeType: offer.mimeType,
        transferredBytes: 0,
        progress: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        status: 'offered',
        createdAt: Date.now(),
      };

      this.outgoing.set(id, {
        item,
        file,
        chunkSize,
        abortController: new AbortController(),
        startedAt: 0,
        lastEmitAt: 0,
        lastSampleBytes: 0,
        lastSampleAt: 0,
      });

      this.sendControl({ type: 'file-offer', offer });
    }

    this.emitState();
  }

  // Keep the same approved peer and transfer ID. Never resume data with a new peer.
  private watch(rec: IncomingRecord) {
    clearTimeout(rec.retry);
    rec.lastChunk = Date.now();
    const tick = () => {
      if (rec.item.status !== 'transferring' || rec.finishing) return;
      if (Date.now() - (rec.lastChunk ?? 0) >= 8000) {
        this.sendControl({
          type: 'file-resume',
          transferId: rec.item.id,
          next: rec.assembler.next,
        });
        rec.lastChunk = Date.now();
      }
      rec.retry = setTimeout(tick, 4000);
    };
    rec.retry = setTimeout(tick, 4000);
  }
  private failSave(rec: IncomingRecord) {
    if (rec.item.status !== 'transferring') return;
    this.cancelTransfer(rec.item.id);
    rec.item.status = 'error';
    rec.item.errorMessage = 'Gagal menyimpan di perangkat. Periksa ruang kosong dan izin browser.';
    rec.writer?.abort();
    this.emitState();
  }

  public acceptOffer(transferId: string): void {
    const offer = this.pendingOffers.get(transferId);
    if (!offer) return;

    this.pendingOffers.delete(transferId);
    const rec = this.incoming.get(transferId);
    if (rec) {
      rec.item.status = 'transferring';
      rec.startedAt = performance.now();
      rec.lastSampleAt = rec.startedAt;
      rec.lastSampleBytes = 0;
    }

    if (!rec) return;
    if (hasStorage()) {
      rec.writer = new LocalWriter(offer, () => this.failSave(rec));
      rec.assembler.flush = (block, next) =>
        rec.writer!.write(block, () => {
          if (rec.item.status === 'transferring')
            this.sendControl({ type: 'file-progress', transferId, next });
        });
    }
    if (typeof window !== 'undefined') this.watch(rec);
    this.sendControl({ type: 'file-accept', transferId, windowed: !!rec.writer });
    this.emitState();
  }

  public acceptAllOffers(): void {
    const ids = Array.from(this.pendingOffers.keys());
    for (const id of ids) {
      this.acceptOffer(id);
    }
  }

  public rejectOffer(transferId: string): void {
    const offer = this.pendingOffers.get(transferId);
    if (!offer) return;

    this.pendingOffers.delete(transferId);
    const rec = this.incoming.get(transferId);
    if (rec) {
      rec.item.status = 'rejected';
      clearTimeout(rec.retry);
      rec.writer?.abort();
      rec.assembler.clear();
      this.incomingByNumericId.delete(rec.item.numericId);
    }

    this.sendControl({
      type: 'file-reject',
      transferId,
      reason: 'Ditolak oleh penerima.',
    });
    this.emitState();
  }

  public cancelTransfer(transferId: string): void {
    const outRec = this.outgoing.get(transferId);
    if (outRec && (outRec.item.status === 'offered' || outRec.item.status === 'transferring')) {
      outRec.abortController.abort();
      outRec.item.status = 'cancelled';
      outRec.item.speedBytesPerSec = 0;
      outRec.item.etaSeconds = null;
      this.sendControl({
        type: 'file-cancel',
        transferId,
        reason: 'Dibatalkan oleh pengirim.',
      });
      this.callbacks.onStatusAnnouncement(`Pengiriman ${outRec.item.name} dibatalkan.`);
      this.emitState();
      return;
    }

    const inRec = this.incoming.get(transferId);
    if (inRec && (inRec.item.status === 'offered' || inRec.item.status === 'transferring')) {
      this.pendingOffers.delete(transferId);
      clearTimeout(inRec.retry);
      inRec.writer?.abort();
      inRec.assembler.clear();
      this.incomingByNumericId.delete(inRec.item.numericId);
      inRec.item.status = 'cancelled';
      inRec.item.speedBytesPerSec = 0;
      inRec.item.etaSeconds = null;
      this.sendControl({
        type: 'file-cancel',
        transferId,
        reason: 'Dibatalkan oleh penerima.',
      });
      this.callbacks.onStatusAnnouncement(`Penerimaan ${inRec.item.name} dibatalkan.`);
      this.emitState();
    }
  }

  public triggerDownload(transferId: string): boolean {
    const rec = this.incoming.get(transferId);
    if (!rec || !rec.item.downloadUrl) return false;

    const anchor = document.createElement('a');
    anchor.href = rec.item.downloadUrl;
    anchor.download = rec.item.name;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    if (!rec.item.downloaded) {
      rec.item.downloaded = true;
      this.emitState();
    }
    return true;
  }

  public removeFinishedItem(transferId: string): void {
    const outRec = this.outgoing.get(transferId);
    if (outRec && outRec.item.status !== 'transferring' && outRec.item.status !== 'offered') {
      this.outgoing.delete(transferId);
      this.emitState();
      return;
    }

    const inRec = this.incoming.get(transferId);
    if (inRec && inRec.item.status !== 'transferring' && inRec.item.status !== 'offered') {
      if (inRec.item.downloadUrl) {
        URL.revokeObjectURL(inRec.item.downloadUrl);
      }
      clearTimeout(inRec.retry);
      inRec.writer?.abort();
      inRec.assembler.clear();
      inRec.blob = null;
      this.incomingByNumericId.delete(inRec.item.numericId);
      this.incoming.delete(transferId);
      this.emitState();
    }
  }

  public handleControlRaw(raw: string): void {
    try {
      const msg = JSON.parse(raw) as DataChannelControlMessage;
      this.handleControlMessage(msg);
    } catch {
      // Ignore malformed control message
    }
  }

  public handleBinaryChunk(buffer: ArrayBuffer): void {
    const decoded = decodeChunkPacket(buffer);
    if (!decoded) return;

    const rec = this.incomingByNumericId.get(decoded.numericId);
    if (!rec || rec.item.status !== 'transferring') return;

    if (rec.finishing || rec.assembler.receivedBytes + decoded.payload.byteLength > rec.item.size)
      return;
    if (
      !decoded.payload.byteLength ||
      (rec.writer && decoded.chunkSeq - rec.assembler.next > 2048)
    ) {
      this.cancelTransfer(rec.item.id);
      return;
    }
    const accepted = rec.assembler.addChunk(decoded.chunkSeq, decoded.payload);
    if (!accepted) return;

    rec.lastChunk = Date.now();
    rec.item.transferredBytes = rec.assembler.receivedBytes;

    const now = performance.now();
    this.updateMetrics(rec, now);

    if (rec.assembler.isComplete()) {
      this.finalizeIncoming(rec);
      return;
    }

    if (now - rec.lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
      rec.lastEmitAt = now;
      this.emitState();
    }
  }

  public reset(): void {
    for (const rec of this.outgoing.values()) {
      rec.abortController.abort();
    }
    for (const rec of this.incoming.values()) {
      if (rec.item.downloadUrl) {
        URL.revokeObjectURL(rec.item.downloadUrl);
      }
      clearTimeout(rec.retry);
      rec.writer?.abort();
      rec.assembler.clear();
      rec.blob = null;
    }

    this.outgoing.clear();
    this.incoming.clear();
    this.incomingByNumericId.clear();
    this.pendingOffers.clear();
    this.sendQueue.length = 0;
    this.isPumpingQueue = false;
    this.emitState();
  }

  private handleControlMessage(msg: DataChannelControlMessage): void {
    switch (msg.type) {
      case 'file-offer': {
        if (
          !msg.offer ||
          !Number.isSafeInteger(msg.offer.numericId) ||
          msg.offer.numericId < 0 ||
          msg.offer.numericId > 0xffffffff ||
          typeof msg.offer.transferId !== 'string' ||
          this.incoming.has(msg.offer.transferId) ||
          this.outgoing.has(msg.offer.transferId) ||
          this.incomingByNumericId.has(msg.offer.numericId) ||
          !Number.isSafeInteger(msg.offer.size) ||
          msg.offer.size < 0 ||
          !Number.isSafeInteger(msg.offer.totalChunks) ||
          msg.offer.totalChunks < 0 ||
          msg.offer.totalChunks > 0xffffffff ||
          msg.offer.totalChunks > msg.offer.size ||
          typeof msg.offer.mimeType !== 'string'
        )
          return;
        const safeSize = Math.max(0, Number(msg.offer.size) || 0);
        const safeTotalChunks = Math.max(0, Math.floor(Number(msg.offer.totalChunks) || 0));
        const safeOffer: FileOfferPayload = {
          ...msg.offer,
          name: sanitizeFileName(msg.offer.name),
          size: safeSize,
          totalChunks: safeTotalChunks,
        };

        const item: FileTransferItem = {
          id: safeOffer.transferId,
          numericId: safeOffer.numericId,
          direction: 'receive',
          name: safeOffer.name,
          size: safeOffer.size,
          mimeType: safeOffer.mimeType || 'application/octet-stream',
          transferredBytes: 0,
          progress: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          status: 'offered',
          createdAt: Date.now(),
        };

        const rec: IncomingRecord = {
          item,
          offer: safeOffer,
          assembler: new OrderedChunkAssembler(
            safeOffer.totalChunks,
            safeOffer.size,
            4 * 1024 * 1024,
          ),
          completeSignaled: false,
          blob: null,
          startedAt: 0,
          lastEmitAt: 0,
          lastSampleBytes: 0,
          lastSampleAt: 0,
        };

        this.incoming.set(safeOffer.transferId, rec);
        this.incomingByNumericId.set(safeOffer.numericId, rec);
        this.pendingOffers.set(safeOffer.transferId, safeOffer);

        if (this.autoAccept) {
          this.acceptOffer(safeOffer.transferId);
          return;
        }

        this.callbacks.onStatusAnnouncement(
          `File masuk ditawarkan: ${safeOffer.name} (${formatBytes(safeOffer.size)}).`,
        );
        this.emitState();
        return;
      }

      case 'file-progress':
      case 'file-resume': {
        const rec = this.outgoing.get(msg.transferId);
        if (
          !rec ||
          rec.item.status !== 'transferring' ||
          !Number.isSafeInteger(msg.next) ||
          msg.next < 0 ||
          msg.next > Math.ceil(rec.file.size / rec.chunkSize)
        )
          return;
        if (rec.confirmed !== undefined) rec.confirmed = Math.max(rec.confirmed, msg.next);
        if (
          msg.type === 'file-resume' &&
          rec.startedAt > 0 &&
          !this.sendQueue.includes(msg.transferId)
        ) {
          rec.abortController.abort();
          rec.abortController = new AbortController();
          rec.startSeq = msg.next;
          this.sendQueue.unshift(msg.transferId);
          void this.pumpSendQueue();
        }
        return;
      }
      case 'file-accept': {
        const outRec = this.outgoing.get(msg.transferId);
        if (!outRec || outRec.item.status !== 'offered') return;
        outRec.item.status = 'transferring';
        if (msg.windowed) outRec.confirmed = 0;
        this.sendQueue.push(msg.transferId);
        this.emitState();
        void this.pumpSendQueue();
        return;
      }

      case 'file-reject': {
        const outRec = this.outgoing.get(msg.transferId);
        if (!outRec) return;
        outRec.abortController.abort();
        outRec.item.status = 'rejected';
        outRec.item.errorMessage = msg.reason || 'Ditolak oleh penerima.';
        this.callbacks.onStatusAnnouncement(`${outRec.item.name} ditolak oleh penerima.`);
        this.emitState();
        return;
      }

      case 'file-cancel': {
        const outRec = this.outgoing.get(msg.transferId);
        if (outRec && (outRec.item.status === 'offered' || outRec.item.status === 'transferring')) {
          outRec.abortController.abort();
          outRec.item.status = 'cancelled';
          outRec.item.errorMessage = msg.reason || 'Dibatalkan oleh penerima.';
          outRec.item.speedBytesPerSec = 0;
          outRec.item.etaSeconds = null;
          this.callbacks.onStatusAnnouncement(`${outRec.item.name} dibatalkan oleh penerima.`);
          this.emitState();
          return;
        }

        const inRec = this.incoming.get(msg.transferId);
        if (inRec && (inRec.item.status === 'offered' || inRec.item.status === 'transferring')) {
          this.pendingOffers.delete(msg.transferId);
          clearTimeout(inRec.retry);
          inRec.writer?.abort();
          inRec.assembler.clear();
          this.incomingByNumericId.delete(inRec.item.numericId);
          inRec.item.status = 'cancelled';
          inRec.item.errorMessage = msg.reason || 'Dibatalkan oleh pengirim.';
          inRec.item.speedBytesPerSec = 0;
          inRec.item.etaSeconds = null;
          this.callbacks.onStatusAnnouncement(`${inRec.item.name} dibatalkan oleh pengirim.`);
          this.emitState();
        }
        return;
      }

      case 'file-complete': {
        const inRec = this.incoming.get(msg.transferId);
        if (!inRec || inRec.item.status !== 'transferring') return;

        inRec.completeSignaled = true;
        if (inRec.assembler.isComplete()) {
          this.finalizeIncoming(inRec);
        }
        return;
      }

      case 'file-received-ack': {
        const outRec = this.outgoing.get(msg.transferId);
        if (!outRec) return;
        if (outRec.item.status === 'transferring') {
          outRec.item.progress = 100;
          outRec.item.transferredBytes = outRec.item.size;
          outRec.item.status = 'completed';
          outRec.item.speedBytesPerSec = 0;
          outRec.item.etaSeconds = 0;
          outRec.item.completedAt = Date.now();
          if (typeof window !== 'undefined')
            historyEvent(outRec.item.name, outRec.item.size, 'Terkirim');
          this.callbacks.onStatusAnnouncement(`${outRec.item.name} selesai dikirim.`);
          this.emitState();
        }
        return;
      }
    }
  }

  private async finalizeIncoming(rec: IncomingRecord): Promise<void> {
    if (rec.finishing) return;
    rec.finishing = true;
    clearTimeout(rec.retry);
    if (rec.item.status !== 'transferring') return;

    let blob = rec.assembler.finalizeBlob(rec.offer.mimeType);
    if (rec.writer) {
      try {
        blob = await rec.writer.finish(blob);
      } catch {
        this.failSave(rec);
        return;
      }
      if (this.incoming.get(rec.item.id) !== rec || rec.item.status !== 'transferring') return;
    }
    if (typeof window !== 'undefined')
      historyEvent(rec.item.name, blob.size, rec.writer ? 'Disimpan lokal' : 'Diterima sementara');
    this.incomingByNumericId.delete(rec.item.numericId);

    const url = URL.createObjectURL(blob);
    rec.blob = blob;
    rec.item.downloadUrl = url;
    rec.item.transferredBytes = rec.offer.size;
    rec.item.progress = 100;
    rec.item.status = 'completed';
    rec.item.speedBytesPerSec = 0;
    rec.item.etaSeconds = 0;
    rec.item.completedAt = Date.now();

    this.sendControl({ type: 'file-received-ack', transferId: rec.item.id });
    this.callbacks.onStatusAnnouncement(
      rec.writer
        ? `${rec.item.name} tersimpan di Local Vault.`
        : `${rec.item.name} selesai diterima dan siap disimpan.`,
    );
    this.emitState();
  }

  private async pumpSendQueue(): Promise<void> {
    if (this.isPumpingQueue) return;
    this.isPumpingQueue = true;

    try {
      while (this.sendQueue.length > 0) {
        const nextId = this.sendQueue.shift();
        if (!nextId) continue;
        const rec = this.outgoing.get(nextId);
        if (!rec || rec.item.status !== 'transferring') continue;
        await this.streamFile(rec);
      }
    } finally {
      this.isPumpingQueue = false;
    }
  }

  private async streamFile(rec: OutgoingRecord): Promise<void> {
    if (!this.hasOpenDataChannel()) {
      rec.item.status = 'error';
      rec.item.errorMessage = 'Jalur transfer P2P tidak terbuka.';
      this.emitState();
      return;
    }

    const { file, chunkSize, abortController } = rec;
    rec.startedAt = performance.now();
    rec.lastSampleAt = rec.startedAt;
    rec.lastSampleBytes = 0;

    // Reusable packet scratch buffer avoids per-chunk heap allocation & GC churn
    const scratch = new Uint8Array(CHUNK_HEADER_BYTES + chunkSize);
    const scratchView = new DataView(scratch.buffer);
    scratchView.setUint32(0, rec.item.numericId >>> 0, false);

    // Double-buffered sequential disk read-ahead (4 MiB blocks)
    let seq = rec.startSeq ?? 0;
    let pushedBytes = Math.min(seq * chunkSize, file.size);
    const alignedBlock = Math.floor(READ_BLOCK_SIZE / chunkSize) * chunkSize;
    let nextReadOffset = Math.min(pushedBytes + alignedBlock, file.size);
    let nextBlockPromise: Promise<ArrayBuffer> | null =
      file.size > pushedBytes ? file.slice(pushedBytes, nextReadOffset).arrayBuffer() : null;

    const usedChannels = new Set<RTCDataChannel>();

    try {
      while (nextBlockPromise !== null) {
        const blockBuf = await nextBlockPromise;
        if (abortController.signal.aborted || !this.hasOpenDataChannel()) {
          return;
        }

        // Kick off next 4 MiB disk read immediately in parallel while sending current block
        if (nextReadOffset < file.size) {
          const end = Math.min(nextReadOffset + alignedBlock, file.size);
          nextBlockPromise = file.slice(nextReadOffset, end).arrayBuffer();
          nextReadOffset = end;
        } else {
          nextBlockPromise = null;
        }

        const blockBytes = new Uint8Array(blockBuf);
        let blockOffset = 0;

        while (blockOffset < blockBytes.byteLength) {
          if (abortController.signal.aborted || !this.hasOpenDataChannel()) {
            return;
          }

          // Bound uncommitted data even when storage is slower than the network.
          while (
            rec.confirmed !== undefined &&
            (seq - rec.confirmed) * chunkSize >= 24 * 1024 * 1024
          ) {
            if (abortController.signal.aborted || rec.item.status !== 'transferring') return;
            await new Promise((resolve) => setTimeout(resolve, 30));
          }
          // Dynamic Least-Buffered Lane Dispatch across up to 4 parallel RTCPeerConnection pipes
          let targetLane = selectLeastBufferedLane(this.dataChannels, LANE_HIGH_WATER_MARK);
          while (!targetLane) {
            await this.waitForAnyLaneDrain(abortController.signal);
            if (abortController.signal.aborted || !this.hasOpenDataChannel()) {
              return;
            }
            targetLane = selectLeastBufferedLane(this.dataChannels, LANE_HIGH_WATER_MARK);
          }

          const sliceLen = Math.min(chunkSize, blockBytes.byteLength - blockOffset);
          scratchView.setUint32(4, seq >>> 0, false);
          scratch.set(blockBytes.subarray(blockOffset, blockOffset + sliceLen), CHUNK_HEADER_BYTES);

          const packet =
            sliceLen === chunkSize ? scratch : scratch.subarray(0, CHUNK_HEADER_BYTES + sliceLen);
          targetLane.send(packet);
          usedChannels.add(targetLane);

          blockOffset += sliceLen;
          pushedBytes += sliceLen;
          seq += 1;

          const now = performance.now();
          if (now - rec.lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
            const totalBuffered = this.sumBufferedAmount(usedChannels);
            rec.item.transferredBytes = Math.min(
              file.size,
              Math.max(rec.item.transferredBytes, pushedBytes - totalBuffered),
            );
            this.updateMetrics(rec, now);
            rec.lastEmitAt = now;
            this.emitState();
          }
        }
      }

      if (abortController.signal.aborted || !this.hasOpenDataChannel()) {
        return;
      }

      // Flush remaining SCTP buffers across all used parallel lanes
      await this.waitForFullFlush(usedChannels, rec, pushedBytes, abortController.signal);

      if (abortController.signal.aborted || !this.hasOpenDataChannel()) {
        return;
      }

      this.sendControl({
        type: 'file-complete',
        transferId: rec.item.id,
        totalBytes: file.size,
      });

      // Only the receiver can confirm successful assembly and local persistence.
    } catch (err) {
      if (abortController.signal.aborted) return;
      rec.item.status = 'error';
      rec.item.errorMessage = err instanceof Error ? err.message : 'Gagal mengirim potongan file.';
      this.sendControl({
        type: 'file-cancel',
        transferId: rec.item.id,
        reason: rec.item.errorMessage,
      });
      this.emitState();
    }
  }

  private hasOpenDataChannel(): boolean {
    return this.dataChannels.some((ch) => ch.readyState === 'open');
  }

  private sumBufferedAmount(channels: Iterable<RTCDataChannel>): number {
    let total = 0;
    for (const ch of channels) {
      if (ch.readyState === 'open') {
        total += ch.bufferedAmount;
      }
    }
    return total;
  }

  private waitForAnyLaneDrain(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const snapshot = this.dataChannels.filter((ch) => ch.readyState === 'open');
      if (
        signal.aborted ||
        snapshot.length === 0 ||
        selectLeastBufferedLane(snapshot, LANE_HIGH_WATER_MARK) !== null
      ) {
        resolve();
        return;
      }

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        for (const ch of snapshot) {
          ch.removeEventListener('bufferedamountlow', onLow);
          ch.removeEventListener('close', done);
        }
        signal.removeEventListener('abort', done);
        window.clearInterval(pollTimer);
        resolve();
      };

      const onLow = () => {
        if (selectLeastBufferedLane(this.dataChannels, LANE_HIGH_WATER_MARK) !== null) {
          done();
        }
      };

      for (const ch of snapshot) {
        ch.addEventListener('bufferedamountlow', onLow);
        ch.addEventListener('close', done);
      }
      signal.addEventListener('abort', done);

      const pollTimer = window.setInterval(() => {
        if (
          signal.aborted ||
          !this.hasOpenDataChannel() ||
          selectLeastBufferedLane(this.dataChannels, LANE_LOW_WATER_MARK) !== null ||
          selectLeastBufferedLane(this.dataChannels, LANE_HIGH_WATER_MARK) !== null
        ) {
          done();
        }
      }, 12);
    });
  }

  private waitForFullFlush(
    usedChannels: Set<RTCDataChannel>,
    rec: OutgoingRecord,
    pushedBytes: number,
    signal: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve) => {
      if (
        signal.aborted ||
        !this.hasOpenDataChannel() ||
        this.sumBufferedAmount(usedChannels) === 0
      ) {
        resolve();
        return;
      }

      const timer = window.setInterval(() => {
        if (signal.aborted || !this.hasOpenDataChannel() || rec.item.status !== 'transferring') {
          window.clearInterval(timer);
          resolve();
          return;
        }

        const totalBuffered = this.sumBufferedAmount(usedChannels);
        const now = performance.now();
        rec.item.transferredBytes = Math.min(
          rec.item.size,
          Math.max(rec.item.transferredBytes, pushedBytes - totalBuffered),
        );
        this.updateMetrics(rec, now);
        rec.lastEmitAt = now;
        this.emitState();

        if (totalBuffered === 0) {
          window.clearInterval(timer);
          resolve();
        }
      }, 35);
    });
  }

  private updateMetrics(
    rec: {
      item: FileTransferItem;
      startedAt: number;
      lastSampleBytes: number;
      lastSampleAt: number;
    },
    now: number,
  ): void {
    const { item } = rec;
    item.progress =
      item.size > 0 ? Math.min(100, Math.round((item.transferredBytes / item.size) * 100)) : 100;

    const windowMs = now - rec.lastSampleAt;
    if (windowMs >= 250) {
      const deltaBytes = Math.max(0, item.transferredBytes - rec.lastSampleBytes);
      const instantSpeed = (deltaBytes / windowMs) * 1000;
      item.speedBytesPerSec =
        item.speedBytesPerSec > 0 ? item.speedBytesPerSec * 0.6 + instantSpeed * 0.4 : instantSpeed;
      rec.lastSampleAt = now;
      rec.lastSampleBytes = item.transferredBytes;
    } else if (item.speedBytesPerSec === 0) {
      const elapsedSec = Math.max(0.05, (now - rec.startedAt) / 1000);
      item.speedBytesPerSec = item.transferredBytes / elapsedSec;
    }

    const remaining = Math.max(0, item.size - item.transferredBytes);
    item.etaSeconds = item.speedBytesPerSec > 0 ? remaining / item.speedBytesPerSec : null;
  }

  private sendControl(msg: DataChannelControlMessage): void {
    if (!this.controlChannel || this.controlChannel.readyState !== 'open') return;
    this.controlChannel.send(JSON.stringify(msg));
  }

  private emitState(): void {
    const combined: FileTransferItem[] = [
      ...Array.from(this.outgoing.values()).map((r) => ({ ...r.item })),
      ...Array.from(this.incoming.values()).map((r) => ({ ...r.item })),
    ].sort((a, b) => b.createdAt - a.createdAt);

    this.callbacks.onTransfersChange(combined);
    this.callbacks.onPendingOffersChange(Array.from(this.pendingOffers.values()));
  }
}
