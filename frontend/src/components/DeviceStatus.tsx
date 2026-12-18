import type { DeviceInfo, SessionPhase, TransportRoute } from '../../../shared/types';
import { DeviceKindIcon, PowerIcon, ShieldCheckIcon } from './Icons';

interface DeviceStatusProps {
  phase: SessionPhase;
  peer: DeviceInfo | null;
  sessionCode: string | null;
  verificationCode: string | null;
  transportRoute: TransportRoute;
  activeLanes: number;
  onEndSession: () => void;
}

export function DeviceStatus({
  phase,
  peer,
  sessionCode,
  verificationCode,
  transportRoute,
  activeLanes,
  onEndSession,
}: DeviceStatusProps) {
  const visualState =
    phase === 'connected'
      ? 'connected'
      : phase === 'waiting-peer' ||
          phase === 'awaiting-approval' ||
          phase === 'connecting-p2p'
        ? 'pending'
        : 'idle';

  const title = (() => {
    switch (phase) {
      case 'connected':
        return peer ? peer.name : 'Terhubung';
      case 'connecting-p2p':
        return 'Menyambungkan P2P…';
      case 'awaiting-approval':
        return 'Menunggu Izin Host';
      case 'waiting-peer':
        return 'Menunggu Perangkat';
      default:
        return '4 Jalur P2P';
    }
  })();

  const routeText = (() => {
    if (phase === 'connected') {
      const base =
        transportRoute === 'direct-p2p'
          ? 'P2P Langsung'
          : transportRoute === 'relay'
            ? 'Via Relay'
            : 'DTLS Aktif';
      const lanes = activeLanes > 1 ? ` · ${activeLanes} jalur` : '';
      const id = verificationCode ? ` · ID ${verificationCode}` : '';
      return `${base}${lanes}${id}`;
    }
    if (phase === 'waiting-peer' && sessionCode) {
      return `Kode ${sessionCode.slice(0, 3)} ${sessionCode.slice(3)} · Terkunci 2 perangkat`;
    }
    if (phase === 'awaiting-approval' && verificationCode) {
      return `Kode verifikasi ${verificationCode}`;
    }
    return 'Enkripsi DTLS · Tanpa server file';
  })();

  return (
    <section className="obsidian-dock" aria-live="polite" aria-label="Status koneksi perangkat">
      <div className="dock-primary">
        <div className="dock-icon" data-state={visualState}>
          {phase === 'connected' ? (
            <DeviceKindIcon kind={peer?.kind ?? 'phone'} size={20} />
          ) : (
            <ShieldCheckIcon size={20} />
          )}
        </div>
        <div style={{ minWidth: 0 }}>
          <h2 className="dock-title">{title}</h2>
          <div className="dock-meta tabular">{routeText}</div>
        </div>
      </div>

      {phase !== 'idle' ? (
        <button
          type="button"
          className="btn btn-dock-danger"
          onClick={onEndSession}
        >
          <PowerIcon size={15} />
          Akhiri
        </button>
      ) : (
        <span className="dock-tag" data-tone="idle">
          DTLS
        </span>
      )}
    </section>
  );
}
