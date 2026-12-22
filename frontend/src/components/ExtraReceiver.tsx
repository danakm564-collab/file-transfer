import { useEffect, useState } from 'react';
import type { DeviceKind, FileTransferItem, PendingPeerRequest } from '../../../shared/types';
import { PeerConnectionService } from '../services/connection';
import { FileTransferManager } from '../services/fileTransfer';
import { useAwake } from './Storage';

// Each extra recipient gets an isolated, individually approved session and progress queue.
export function ExtraReceiver({
  name,
  kind,
  targets,
  id,
  remove,
}: {
  name: string;
  kind: DeviceKind;
  targets: Map<number, FileTransferManager>;
  id: number;
  remove: () => void;
}) {
  const [status, setStatus] = useState('Menyiapkan sesi…');
  const [request, setRequest] = useState<PendingPeerRequest | null>(null);
  const [service, setService] = useState<PeerConnectionService>();
  const [items, setItems] = useState<FileTransferItem[]>([]);
  useAwake(items.some((item) => item.status === 'transferring'));
  useEffect(() => {
    let stopped = false;
    const manager = new FileTransferManager({
      onTransfersChange: setItems,
      onPendingOffersChange: (offers) => {
        if (offers.length) manager.rejectOffer(offers[0].transferId);
      },
      onStatusAnnouncement: () => {},
    });
    let peer = '';
    const conn = new PeerConnectionService({
      onPhaseChange: (phase) => {
        if (phase === 'connected') {
          targets.set(id, manager);
          setStatus(peer + ' · ikut menerima kiriman baru');
        } else targets.delete(id);
      },
      onSessionCreated: (info) => setStatus('Kode tambahan · ' + info.code),
      onSignalSocketChange: () => {},
      onRouteChange: () => {},
      onJoinPending: () => {},
      onPeerJoinRequest: setRequest,
      onPaired: (info) => {
        peer = info.peer.name;
        setStatus('Menghubungkan ' + peer);
        setRequest(null);
      },
      onDataChannelsState: (...args) => manager.attachChannels(...args),
      onControlMessage: (raw) => manager.handleControlRaw(raw),
      onDataBinaryMessage: () => {},
      onError: setStatus,
      onNotice: setStatus,
      onSessionReset: () => {
        targets.delete(id);
        manager.reset();
        setStatus('Sesi tambahan berakhir.');
      },
    });
    setService(conn);
    void conn
      .init()
      .then(() => {
        if (!stopped) return conn.createSession(name, kind);
      })
      .catch(() => setStatus('Gagal membuat sesi.'));
    return () => {
      stopped = true;
      targets.delete(id);
      conn.dispose();
      manager.reset();
    };
  }, [name, kind, targets, id]);
  return (
    <div className="ps-entry">
      <p>{status}</p>
      {request && (
        <>
          <p>
            {request.device.name} · ID {request.verificationCode}
          </p>
          <div className="ps-actions">
            <button onClick={() => service?.approvePeer(request.peerId)}>Setujui penerima</button>
            <button onClick={() => service?.rejectPeer(request.peerId)}>Tolak</button>
          </div>
        </>
      )}
      {items.map((i) => (
        <p key={i.id}>
          {i.name} ·{' '}
          {i.status === 'completed'
            ? 'Selesai'
            : i.status === 'transferring'
              ? i.progress + '%'
              : i.status === 'offered'
                ? 'Menunggu'
                : i.errorMessage || 'Dibatalkan'}
        </p>
      ))}
      <button className="btn btn-glass btn-sm" onClick={remove}>
        Lepas penerima
      </button>
    </div>
  );
}
