export interface VaultReadiness {
  status: 'ready' | 'not-ready';
  database: 'ok' | 'unavailable';
  objectStorage: 'ok' | 'unavailable';
}

export interface VaultReadinessChecks {
  database(): Promise<void>;
  objectStorage(): Promise<void>;
}

const unavailable = (): VaultReadiness => ({
  status: 'not-ready',
  database: 'unavailable',
  objectStorage: 'unavailable',
});

// This endpoint is public. Limit dependency reads to one pair per process per
// cache interval and coalesce concurrent callers. Cache failures as well as
// successes; never reveal SDK errors, credentials, bucket names or user data.
export function createVaultReadiness(
  getChecks: () => VaultReadinessChecks | null,
  { cacheMs = 60_000, now = Date.now }: { cacheMs?: number; now?: () => number } = {},
): () => Promise<VaultReadiness> {
  let cached: { value: VaultReadiness; expiresAt: number } | null = null;
  let inFlight: Promise<VaultReadiness> | null = null;

  const check = async (probe: () => Promise<void>): Promise<'ok' | 'unavailable'> => {
    try {
      await probe();
      return 'ok';
    } catch {
      return 'unavailable';
    }
  };

  return async () => {
    const checks = getChecks();
    if (!checks) return unavailable();
    if (cached && now() < cached.expiresAt) return cached.value;
    if (inFlight) return inFlight;
    inFlight = Promise.all([
      check(() => checks.database()),
      check(() => checks.objectStorage()),
    ]).then(([database, objectStorage]): VaultReadiness => {
      const value: VaultReadiness = {
        status: database === 'ok' && objectStorage === 'ok' ? 'ready' : 'not-ready',
        database,
        objectStorage,
      };
      cached = { value, expiresAt: now() + cacheMs };
      return value;
    }).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}
