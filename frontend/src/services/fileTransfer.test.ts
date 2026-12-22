import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHUNK_HEADER_BYTES,
  FileTransferManager,
  OrderedChunkAssembler,
  chooseSafeChunkSize,
  decodeChunkPacket,
  encodeChunkPacket,
  extractPastedFiles,
  formatBytes,
  formatEta,
  sanitizeFileName,
  selectLeastBufferedLane,
} from './fileTransfer.js';

test('encodeChunkPacket and decodeChunkPacket round-trip binary payload accurately', () => {
  const payload = new Uint8Array([1, 2, 3, 42, 128, 255]);
  const packet = encodeChunkPacket(17, 9021, payload);

  assert.equal(packet.byteLength, CHUNK_HEADER_BYTES + payload.byteLength);

  const decoded = decodeChunkPacket(packet);
  assert.ok(decoded);
  assert.equal(decoded.numericId, 17);
  assert.equal(decoded.chunkSeq, 9021);
  assert.deepEqual(Array.from(decoded.payload), Array.from(payload));
});

test('decodeChunkPacket rejects truncated buffers', () => {
  assert.equal(decodeChunkPacket(new ArrayBuffer(4)), null);
});

test('chooseSafeChunkSize targets 64 KiB Wi-Fi SCTP sweet spot and clamps safely on smaller peers', () => {
  assert.equal(chooseSafeChunkSize(16384), 16384);
  assert.equal(chooseSafeChunkSize(65536), 65536 - CHUNK_HEADER_BYTES - 1024);
  assert.equal(chooseSafeChunkSize(262144), 64 * 1024);
  assert.equal(chooseSafeChunkSize(0), 64 * 1024);
});

test('selectLeastBufferedLane dispatches dynamically to lowest-buffered open lane', () => {
  const lanes = [
    { id: 0, readyState: 'open', bufferedAmount: 1_500_000 },
    { id: 1, readyState: 'closed', bufferedAmount: 0 },
    { id: 2, readyState: 'open', bufferedAmount: 250_000 },
    { id: 3, readyState: 'open', bufferedAmount: 900_000 },
  ];

  const picked = selectLeastBufferedLane(lanes, 2_000_000);
  assert.ok(picked);
  assert.equal(picked.id, 2);

  // Returns null when all open lanes hit high-water mark
  const saturated = [
    { id: 0, readyState: 'open', bufferedAmount: 2_100_000 },
    { id: 1, readyState: 'open', bufferedAmount: 2_000_000 },
  ];
  assert.equal(selectLeastBufferedLane(saturated, 2_000_000), null);
});

test('OrderedChunkAssembler reassembles out-of-order chunks, ignores duplicates, and compacts blobs accurately', async () => {
  const c0 = new Uint8Array([10, 11, 12, 13]);
  const c1 = new Uint8Array([20, 21, 22, 23]);
  const c2 = new Uint8Array([30, 31, 32]);
  const totalBytes = c0.byteLength + c1.byteLength + c2.byteLength;

  const assembler = new OrderedChunkAssembler(3, totalBytes, 6);

  assert.equal(assembler.addChunk(2, c2), true);
  assert.equal(assembler.isComplete(), false);

  assert.equal(assembler.addChunk(0, c0), true);
  assert.equal(assembler.addChunk(0, c0), false);
  assert.equal(assembler.addChunk(99, c0), false);
  assert.equal(assembler.isComplete(), false);

  assert.equal(assembler.addChunk(1, c1), true);
  assert.equal(assembler.isComplete(), true);

  const blob = assembler.finalizeBlob('application/octet-stream');
  const assembled = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(Array.from(assembled), [10, 11, 12, 13, 20, 21, 22, 23, 30, 31, 32]);
});

test('sanitizeFileName removes path separators and control characters', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), '.._.._etc_passwd');
  assert.equal(sanitizeFileName('  video\u0000.mp4  '), 'video.mp4');
  assert.equal(sanitizeFileName('   '), 'file-tanpa-nama');
});

test('formatBytes and formatEta produce human-readable Indonesian labels', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatEta(0.4), '< 1 dtk');
  assert.equal(formatEta(45), '45 dtk');
  assert.equal(formatEta(125), '2 mnt 5 dtk');
});

test('extractPastedFiles preserves real filenames and auto-names generic clipboard screenshots', () => {
  const fixedDate = new Date(2026, 11, 20, 23, 40, 5);
  const realPdf = new File([new Uint8Array([1, 2, 3])], 'laporan.pdf', { type: 'application/pdf' });
  const screenshot1 = new File([new Uint8Array([9, 8])], 'image.png', { type: 'image/png' });
  const screenshot2 = new File([new Uint8Array([7, 6])], 'image.png', { type: 'image/png' });

  const extracted = extractPastedFiles(
    {
      items: [
        { kind: 'string', getAsFile: () => null },
        { kind: 'file', getAsFile: () => realPdf },
        { kind: 'file', getAsFile: () => screenshot1 },
        { kind: 'file', getAsFile: () => screenshot2 },
      ],
      files: [realPdf],
    },
    fixedDate,
  );

  assert.equal(extracted.length, 3);
  assert.equal(extracted[0].name, 'laporan.pdf');
  assert.equal(extracted[1].name, 'tempel-20261220-234005.png');
  assert.equal(extracted[2].name, 'tempel-20261220-234005-2.png');

  // Falls back to clipboardData.files when items is empty, and ignores plain text
  const fromFiles = extractPastedFiles({ items: [], files: [realPdf] }, fixedDate);
  assert.equal(fromFiles.length, 1);
  assert.equal(fromFiles[0].name, 'laporan.pdf');
  assert.deepEqual(extractPastedFiles({ items: [{ kind: 'string', getAsFile: () => null }] }), []);
});

test('FileTransferManager.triggerDownload marks received file as downloaded and emits state', () => {
  let latestItems: Array<{ id: string; downloaded?: boolean; status: string }> = [];
  const manager = new FileTransferManager({
    onTransfersChange: (items) => {
      latestItems = items;
    },
    onPendingOffersChange: () => undefined,
    onStatusAnnouncement: () => undefined,
  });

  manager.setAutoAccept(true);
  manager.handleControlRaw(
    JSON.stringify({
      type: 'file-offer',
      offer: {
        transferId: 'tx-dl-1',
        numericId: 5,
        name: 'foto.png',
        size: 4,
        mimeType: 'image/png',
        chunkSize: 16,
        totalChunks: 1,
      },
    }),
  );

  const origDoc = (globalThis as Record<string, unknown>).document;
  const origCreateObjUrl = URL.createObjectURL;
  const origRevokeObjUrl = URL.revokeObjectURL;
  const clicked: Array<{ href: string; download: string }> = [];

  (globalThis as Record<string, unknown>).document = {
    createElement: () => {
      const el = {
        href: '',
        download: '',
        rel: '',
        click() {
          clicked.push({ href: el.href, download: el.download });
        },
        remove() {},
      };
      return el;
    },
    body: {
      appendChild() {},
    },
  };
  URL.createObjectURL = () => 'blob:mock-foto';
  URL.revokeObjectURL = () => undefined;

  try {
    const chunk = encodeChunkPacket(5, 0, new Uint8Array([10, 20, 30, 40]));
    manager.handleBinaryChunk(chunk);

    assert.equal(latestItems.length, 1);
    assert.equal(latestItems[0].status, 'completed');
    assert.equal(latestItems[0].downloaded, undefined);

    const ok = manager.triggerDownload('tx-dl-1');
    assert.equal(ok, true);
    assert.equal(clicked.length, 1);
    assert.equal(clicked[0].href, 'blob:mock-foto');
    assert.equal(clicked[0].download, 'foto.png');
    assert.equal(latestItems[0].downloaded, true);
  } finally {
    (globalThis as Record<string, unknown>).document = origDoc;
    URL.createObjectURL = origCreateObjUrl;
    URL.revokeObjectURL = origRevokeObjUrl;
    manager.reset();
  }
});

test('sender waits for a receiver acknowledgement and resends only the missing suffix', async () => {
  let status = '';
  const messages: Array<{ type: string; offer?: { transferId: string } }> = [];
  const packets: number[] = [];
  const manager = new FileTransferManager({
    onTransfersChange: (items) => {
      status = items[0]?.status;
    },
    onPendingOffersChange: () => {},
    onStatusAnnouncement: () => {},
  });
  const ctrl = { readyState: 'open', send: (text: string) => messages.push(JSON.parse(text)) };
  const data = {
    readyState: 'open',
    bufferedAmount: 0,
    send: (bytes: Uint8Array) => packets.push(new DataView(bytes.buffer).getUint32(4)),
  };
  manager.attachChannels(
    ctrl as unknown as RTCDataChannel,
    [data as unknown as RTCDataChannel],
    65536,
  );
  manager.offerFiles([new File([new Uint8Array(155000)], 'test.bin')]);
  const transferId = messages[0].offer!.transferId;
  const send = (type: string, next?: number) =>
    manager.handleControlRaw(JSON.stringify({ type, transferId, next }));
  send('file-accept');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(packets, [0, 1, 2]);
  assert.equal(status, 'transferring');
  send('file-resume', 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(packets, [0, 1, 2, 1, 2]);
  send('file-received-ack');
  assert.equal(status, 'completed');
});

test('age encrypted file opens with the intended key and rejects another identity', async () => {
  const { seal, newKey, unseal } = await import('./packages.js');
  const key = await newKey();
  const f = new File(['file pribadi'], 'contoh.txt');
  const locked = await seal(f, key);
  assert.equal(locked.name, 'contoh.txt.age');
  assert.equal(await (await unseal(locked, key)).text(), await f.text());
  await assert.rejects(async () => unseal(locked, await newKey()));
});

test('directory ZIP preserves the nested path', async () => {
  const { zipFolder } = await import('./packages.js');
  const { ZipReader, BlobReader } = await import('@zip.js/zip.js');
  const file = new File(['test'], 'file.txt');
  Object.defineProperty(file, 'webkitRelativePath', { value: 'root/photos/file.txt' });
  const archive = await zipFolder([file]);
  const reader = new ZipReader(new BlobReader(archive));
  assert.equal((await reader.getEntries())[0].filename, 'root/photos/file.txt');
  await reader.close();
});
