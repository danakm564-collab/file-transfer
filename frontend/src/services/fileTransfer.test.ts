import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHUNK_HEADER_BYTES,
  OrderedChunkAssembler,
  chooseSafeChunkSize,
  decodeChunkPacket,
  encodeChunkPacket,
  formatBytes,
  formatEta,
  sanitizeFileName,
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

test('chooseSafeChunkSize scales up to 240 KiB on 256 KiB+ SCTP peers and clamps safely on smaller peers', () => {
  assert.equal(chooseSafeChunkSize(16384), 16384);
  assert.equal(chooseSafeChunkSize(65536), 65536 - CHUNK_HEADER_BYTES - 1024);
  assert.equal(chooseSafeChunkSize(262144), 240 * 1024);
  assert.equal(chooseSafeChunkSize(0), 64 * 1024);
});

test('OrderedChunkAssembler reassembles out-of-order chunks, ignores duplicates, and compacts blobs accurately', async () => {
  const c0 = new Uint8Array([10, 11, 12, 13]);
  const c1 = new Uint8Array([20, 21, 22, 23]);
  const c2 = new Uint8Array([30, 31, 32]);
  const totalBytes = c0.byteLength + c1.byteLength + c2.byteLength;

  // Low compaction threshold (6 bytes) forces intermediate Blob compaction during assembly
  const assembler = new OrderedChunkAssembler(3, totalBytes, 6);

  // Deliver out of order: 2 -> 0 -> duplicate 0 -> 1
  assert.equal(assembler.addChunk(2, c2), true);
  assert.equal(assembler.isComplete(), false);

  assert.equal(assembler.addChunk(0, c0), true);
  assert.equal(assembler.addChunk(0, c0), false); // duplicate ignored
  assert.equal(assembler.addChunk(99, c0), false); // out-of-range ignored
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
