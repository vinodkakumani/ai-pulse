// Client for the shared digest the Worker cron publishes. Conditional GET: an unchanged digest is a 304.

/**
 * @returns {{ notModified: true, etag } | { digest, etag }}
 * Throws on network errors, non-2xx/304 responses and malformed payloads, so the caller can retry.
 */
export async function fetchHostedDigest(fetchImpl, url, { etag, timeoutMs = 10_000 } = {}) {
  const res = await fetchImpl(url, {
    headers: etag ? { 'if-none-match': etag } : {},
    cache: 'no-store', // we do revalidation ourselves; the browser cache would hide the 304
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 304) return { notModified: true, etag };
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${new URL(url).host}`);
  const digest = await res.json();
  if (!isDigest(digest)) throw new Error(`Malformed digest from ${new URL(url).host}`);
  return { digest, etag: res.headers.get('etag') };
}

export function isDigest(d) {
  return !!d && typeof d === 'object' && Number.isFinite(d.generatedAt) && Array.isArray(d.items) && Array.isArray(d.papers ?? []);
}
