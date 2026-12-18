import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientSignalMessage, ServerSignalMessage } from '../../shared/types.js';
import { ConnectionCoordinator } from './connectionCoordinator.js';
import { SessionManager } from './sessionManager.js';

function createMessageQueue(ws: WebSocket) {
  const queue: ServerSignalMessage[] = [];
  const waiters: Array<(msg: ServerSignalMessage) => void> = [];

  ws.on('message', (data) => {
    const parsed = JSON.parse(data.toString('utf8')) as ServerSignalMessage;
    const waiter = waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      queue.push(parsed);
    }
  });

  return {
    next(timeoutMs = 3000): Promise<ServerSignalMessage> {
      const immediate = queue.shift();
      if (immediate) return Promise.resolve(immediate);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for WS message')), timeoutMs);
        waiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
  };
}

function sendJson(ws: WebSocket, msg: ClientSignalMessage): void {
  ws.send(JSON.stringify(msg));
}

function openClient(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

test('full WebSocket signaling pairing, approval, WebRTC relay, binary rejection, and cleanup', async () => {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/ws' });
  const sessionManager = new SessionManager();
  const coordinator = new ConnectionCoordinator(wss, sessionManager);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  const hostWs = await openClient(port);
  const guestWs = await openClient(port);
  const hostQ = createMessageQueue(hostWs);
  const guestQ = createMessageQueue(guestWs);

  try {
    // 1. Host creates session
    sendJson(hostWs, { type: 'create-session', deviceName: 'Laptop Kerja', deviceKind: 'laptop' });
    const created = await hostQ.next();
    assert.equal(created.type, 'session-created');

    // 2. Guest joins with code + QR token
    sendJson(guestWs, {
      type: 'join-session',
      code: created.code,
      joinToken: created.joinToken,
      deviceName: 'HP Android',
      deviceKind: 'phone',
    });

    const [joinPending, joinRequest] = await Promise.all([guestQ.next(), hostQ.next()]);
    assert.equal(joinPending.type, 'join-pending');
    assert.equal(joinRequest.type, 'peer-join-request');
    assert.equal(joinPending.verificationCode, joinRequest.request.verificationCode);
    assert.equal(joinRequest.request.usedQrToken, true);

    // 3. Premature WebRTC signaling before approval must fail
    sendJson(hostWs, { type: 'webrtc-offer', sdp: { type: 'offer', sdp: 'v=0' } });
    const earlyErr = await hostQ.next();
    assert.equal(earlyErr.type, 'error');
    assert.equal(earlyErr.code, 'PEER_UNAVAILABLE');

    // 4. Host approves guest
    sendJson(hostWs, { type: 'approve-peer', peerId: joinRequest.request.peerId });
    const [hostApproved, guestApproved] = await Promise.all([hostQ.next(), guestQ.next()]);
    assert.equal(hostApproved.type, 'peer-approved');
    assert.equal(guestApproved.type, 'peer-approved');
    assert.equal(hostApproved.initiator, true);
    assert.equal(guestApproved.initiator, false);

    // 5. Exchange SDP Offer, Answer, and ICE Candidate (including parallel laneId)
    sendJson(hostWs, {
      type: 'webrtc-offer',
      laneId: 2,
      sdp: { type: 'offer', sdp: 'mock-offer-sdp' },
    });
    const recvOffer = await guestQ.next();
    assert.equal(recvOffer.type, 'webrtc-offer');
    assert.equal(recvOffer.laneId, 2);
    assert.equal(recvOffer.sdp.sdp, 'mock-offer-sdp');

    sendJson(guestWs, {
      type: 'webrtc-answer',
      laneId: 2,
      sdp: { type: 'answer', sdp: 'mock-answer-sdp' },
    });
    const recvAnswer = await hostQ.next();
    assert.equal(recvAnswer.type, 'webrtc-answer');
    assert.equal(recvAnswer.laneId, 2);
    assert.equal(recvAnswer.sdp.sdp, 'mock-answer-sdp');

    sendJson(hostWs, {
      type: 'webrtc-ice-candidate',
      laneId: 2,
      candidate: { candidate: 'candidate:1 1 UDP 2122252543 192.168.1.5 5000 typ host' },
    });
    const recvIce = await guestQ.next();
    assert.equal(recvIce.type, 'webrtc-ice-candidate');
    assert.equal(recvIce.laneId, 2);

    // 6. Binary file payloads sent to signaling backend must be rejected
    hostWs.send(Buffer.from([1, 2, 3, 4]));
    const binErr = await hostQ.next();
    assert.equal(binErr.type, 'error');
    assert.equal(binErr.code, 'INVALID_MESSAGE');

    // 7. End session clears memory and notifies partner
    sendJson(hostWs, { type: 'end-session' });
    const [hostEnded, guestEnded] = await Promise.all([hostQ.next(), guestQ.next()]);
    assert.equal(hostEnded.type, 'session-ended');
    assert.equal(guestEnded.type, 'session-ended');
    assert.equal(sessionManager.getStats().activeSessions, 0);
  } finally {
    hostWs.close();
    guestWs.close();
    coordinator.dispose();
    await new Promise<void>((resolve) => wss.close(() => server.close(() => resolve())));
  }
});
