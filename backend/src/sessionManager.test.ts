import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionManager } from './sessionManager.js';

test('createSession generates unambiguous 6-char code and joinToken', () => {
  const manager = new SessionManager();
  const session = manager.createSession('host-1', 'Laptop Kerja', 'laptop', 1000);

  assert.equal(session.code.length, 6);
  assert.match(session.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
  assert.equal(session.joinToken.length, 32);
  assert.equal(session.host.role, 'host');
  assert.equal(session.locked, false);
  assert.equal(manager.getStats().activeSessions, 1);
});

test('join flow requires explicit host approval and locks room to 2 peers', () => {
  const manager = new SessionManager();
  const session = manager.createSession('host-1', 'Laptop', 'laptop', 1000);

  // Guest joins with valid QR token
  const join = manager.requestJoin(
    'guest-1',
    session.code.toLowerCase(),
    'HP Android',
    'phone',
    '192.168.1.50',
    session.joinToken,
    2000,
  );
  assert.equal(join.ok, true);
  if (!join.ok) return;

  assert.equal(join.pendingRequest.usedQrToken, true);
  assert.match(join.pendingRequest.verificationCode, /^\d{4}$/);

  // Before approval, WebRTC partner lookup must return null (no premature signaling!)
  assert.equal(manager.getPartnerPeerId('host-1'), null);
  assert.equal(manager.getPartnerPeerId('guest-1'), null);

  // A 3rd device cannot hijack pending slot
  const intruderWhilePending = manager.requestJoin(
    'guest-2',
    session.code,
    'Perangkat Asing',
    'phone',
    '192.168.1.99',
    undefined,
    2500,
  );
  assert.equal(intruderWhilePending.ok, false);
  if (!intruderWhilePending.ok) {
    assert.equal(intruderWhilePending.code, 'SESSION_FULL');
  }

  // Guest cannot self-approve
  const selfApprove = manager.approvePendingPeer('guest-1', 'guest-1', 3000);
  assert.equal(selfApprove.ok, false);
  if (!selfApprove.ok) {
    assert.equal(selfApprove.code, 'UNAUTHORIZED');
  }

  // Host approves guest
  const approved = manager.approvePendingPeer('host-1', 'guest-1', 3000);
  assert.equal(approved.ok, true);
  if (!approved.ok) return;

  assert.equal(approved.session.locked, true);
  assert.equal(manager.getPartnerPeerId('host-1'), 'guest-1');
  assert.equal(manager.getPartnerPeerId('guest-1'), 'host-1');

  // 3rd peer rejected after lock
  const intruderAfterLock = manager.requestJoin(
    'guest-3',
    session.code,
    'Perangkat Asing 2',
    'laptop',
    '192.168.1.100',
    session.joinToken,
    4000,
  );
  assert.equal(intruderAfterLock.ok, false);
  if (!intruderAfterLock.ok) {
    assert.equal(intruderAfterLock.code, 'SESSION_FULL');
  }
});

test('rejectPendingPeer clears pending slot while keeping host session open', () => {
  const manager = new SessionManager();
  const session = manager.createSession('host-1', 'Laptop', 'laptop', 1000);

  const first = manager.requestJoin('guest-1', session.code, 'HP Asing', 'phone', '10.0.0.2', undefined, 2000);
  assert.equal(first.ok, true);

  const rejected = manager.rejectPendingPeer('host-1', 'guest-1');
  assert.equal(rejected.ok, true);
  assert.equal(rejected.rejectedPeerId, 'guest-1');

  // Real phone can now join
  const second = manager.requestJoin('guest-2', session.code, 'HP Saya', 'phone', '10.0.0.3', undefined, 3000);
  assert.equal(second.ok, true);
  if (second.ok) {
    assert.equal(second.pendingRequest.usedQrToken, false);
  }
});

test('removePeer cleans up entire session when paired peer disconnects', () => {
  const manager = new SessionManager();
  const session = manager.createSession('host-1', 'Laptop', 'laptop', 1000);
  manager.requestJoin('guest-1', session.code, 'HP', 'phone', '10.0.0.2', undefined, 2000);
  manager.approvePendingPeer('host-1', 'guest-1', 3000);

  const res = manager.removePeer('guest-1');
  assert.ok(res.destroyedSession);
  assert.deepEqual(res.notifyPeerIds, ['host-1']);
  assert.equal(manager.getStats().activeSessions, 0);
  assert.equal(manager.getStats().connectedPeers, 0);
});

test('cleanupExpiredSessions purges timed-out sessions', () => {
  const manager = new SessionManager({ waitingTtlMs: 5000 });
  manager.createSession('host-1', 'Laptop', 'laptop', 1000);

  assert.equal(manager.cleanupExpiredSessions(4000).length, 0);
  assert.equal(manager.getStats().activeSessions, 1);

  const expired = manager.cleanupExpiredSessions(7000);
  assert.equal(expired.length, 1);
  assert.equal(manager.getStats().activeSessions, 0);
  assert.equal(manager.getStats().connectedPeers, 0);
});

test('rate limits repeated invalid join codes per client key', () => {
  const manager = new SessionManager({ maxJoinFailuresPerWindow: 3, rateLimitWindowMs: 60_000 });
  const ip = '192.168.1.77';

  for (let i = 0; i < 3; i++) {
    const res = manager.requestJoin(`p-${i}`, 'ZZZZZZ', 'HP', 'phone', ip, undefined, 1000 + i);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'SESSION_NOT_FOUND');
  }

  const blocked = manager.requestJoin('p-4', 'ZZZZZZ', 'HP', 'phone', ip, undefined, 2000);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'RATE_LIMITED');
  }
});
