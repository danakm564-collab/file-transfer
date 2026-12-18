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

  const statusLabel = (() => {
    switch (phase) {
      case 'connected':
        return 'Terhubung';
      case 'connecting-p2p':
        return 'Membentuk jalur P2P…';
      case 'awaiting-approval':
        return 'Menunggu persetujuan host';
      case 'waiting-peer':
        return 'Menunggu perangkat lain';
      default:
        return 'Belum terhubung';
    }
  })();

  const baseRouteLabel =
    transportRoute === 'direct-p2p'
      ? 'P2P Langsung'
      : transportRoute === 'relay'
        ? 'Via Relay'
        : 'DTLS Terenkripsi';
  const routeLabel =
    activeLanes > 1 ? `${baseRouteLabel} · ${activeLanes} jalur` : baseRouteLabel;

  return (
    <div className="status-bar" aria-live="polite">
      <div className="status-primary">
        <div className="status-icon-wrap" data-state={visualState}>
          <DeviceKindIcon kind={peer?.kind ?? 'laptop'} size={21} />
        </div>
        <div>
          <div className="status-heading">
            <span className="status-dot" data-state={visualState} aria-hidden="true" />
            <span>{statusLabel}</span>
          </div>
          <div className="status-meta">
            {peer ? (
              <span>Perangkat: {peer.name}</span>
            ) : sessionCode ? (
              <span>
                Kode sesi: <strong className="mono">{sessionCode}</strong>
              </span>
            ) : (
              <span>Mulai sesi baru atau gabung dengan kode</span>
            )}

            {phase === 'connected' && (
              <>
                <span
                  className="meta-chip"
                  data-tone={transportRoute === 'relay' ? 'relay' : 'p2p'}
                >
                  <ShieldCheckIcon size={13} />
                  {routeLabel}
                </span>
                {verificationCode && (
                  <span className="meta-chip mono" title="Kode verifikasi sesi">
                    ID {verificationCode}
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {phase !== 'idle' && (
        <button
          type="button"
          className="btn btn-danger-ghost btn-sm"
          onClick={onEndSession}
        >
          <PowerIcon size={15} />
          Akhiri Sesi
        </button>
      )}
    </div>
  );
}
