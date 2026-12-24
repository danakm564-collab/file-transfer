export interface ReleaseInfo {
  releaseSha: string | null;
}

// Accept only a full Git commit SHA from the hosting platform, never an
// arbitrary value, request query string, or a guessed local Git revision.
export function releaseInfo(value: string | undefined): ReleaseInfo {
  return {
    releaseSha: value && /^[a-f0-9]{40}$/i.test(value) ? value.toLowerCase() : null,
  };
}
