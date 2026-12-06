export async function fetchWithTimeout(fetchImpl, url, { timeoutMs = 10_000, ...init } = {}) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} for ${new URL(url).host}: ${body.slice(0, 200)}`);
  }
  return res;
}

const TRACKING = /^(utm_|ref$|ref_src$|fbclid$|gclid$|mc_)/i;

/** Canonical form used for cross-source dedup. Never throws. */
export function canonicalUrl(raw) {
  try {
    const u = new URL(raw);
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
    u.hash = '';
    const host = u.hostname.replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    const qs = u.searchParams.toString();
    return `${host}${path}${qs ? `?${qs}` : ''}`.toLowerCase();
  } catch {
    return '';
  }
}

export function isSafeHttpUrl(raw) {
  try {
    const { protocol } = new URL(raw);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}
