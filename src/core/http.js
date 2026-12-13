export async function fetchWithTimeout(fetchImpl, url, { timeoutMs = 10_000, userAgent, ...init } = {}) {
  if (userAgent) init.headers = { 'user-agent': userAgent, ...init.headers };
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} for ${new URL(url).host}: ${body.slice(0, 200)}`);
  }
  return res;
}

// arXiv abs/pdf/html pages, HF paper pages and alphaXiv all name the same paper by its arXiv id.
const ARXIV_RE = /(?:arxiv\.org\/(?:abs|pdf|html)\/|huggingface\.co\/papers\/|alphaxiv\.org\/(?:abs|overview)\/)(\d{4}\.\d{4,5})(?:v\d+)?/i;

/** arXiv id (e.g. "2612.01234") for any URL that points at a paper, else null. */
export function arxivId(raw) {
  const m = typeof raw === 'string' ? raw.match(ARXIV_RE) : null;
  return m ? m[1] : null;
}

const TRACKING = /^(utm_|ref$|ref_src$|fbclid$|gclid$|mc_)/i;

/** Canonical form used for cross-source dedup. Never throws. */
export function canonicalUrl(raw) {
  const id = arxivId(raw);
  if (id) return `arxiv:${id}`; // HN linking the PDF and HF linking its page are the same story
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
