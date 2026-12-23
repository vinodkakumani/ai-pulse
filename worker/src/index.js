// AI Pulse server: a cron builds the digest twice a day with the same pipeline the extension runs,
// stores it in KV, and serves it as one small JSON file with a content ETag (unchanged = 304).
import { buildDigest } from '../../src/core/pipeline.js';

export const KEY = 'digest:latest';
const HISTORY_TTL_S = 90 * 86400; // keep 90 days of digests for ranking evals
const KEEP_LLM_DIGEST_MS = 26 * 3600_000; // a Gemini outage shouldn't replace a good digest with a heuristic one (rides out 2 failed runs)
const DEFAULT_UA = 'AI-Pulse-Bot/1.0 (+https://github.com/vinodkakumani/ai-pulse)';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'if-none-match', // not CORS-safelisted, so clients preflight
  'access-control-expose-headers': 'etag',
  'access-control-max-age': '86400', // Chrome caps this at 2h; still saves most preflights
};

async function sha256hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// What a reader sees. Scores and timestamps drift every run (recency decay), so they stay out of the ETag.
const visible = ({ id, headline, summary, why, category, url, also }) => [id, headline, summary, why, category, url, also?.map((a) => a.url)];

/** ETag over what readers see, so an unchanged digest stays a 304 and costs no KV write. */
export async function contentEtag(digest) {
  const body = JSON.stringify([digest.items.map(visible), (digest.papers ?? []).map(visible)]);
  return `"${(await sha256hex(body)).slice(0, 32)}"`;
}

const isLlmRanked = (d) => !d.llmError && d.rankedBy !== 'heuristic';

/** Build and store. Returns what happened, for logs and the /run endpoint. */
export async function build(env, now = Date.now(), fetchImpl = (u, init) => fetch(u, init)) {
  const cfg = {
    geminiApiKey: env.GEMINI_API_KEY ?? '',
    userAgent: env.USER_AGENT || DEFAULT_UA,
    ...(env.GEMINI_MODEL && { geminiModel: env.GEMINI_MODEL }),
  };
  const digest = await buildDigest({ fetchImpl, cfg, now }); // throws only if every source failed
  const etag = await contentEtag(digest);
  const prev = (await env.DIGEST.getWithMetadata(KEY, 'text')).metadata;

  if (prev?.etag === etag) return { written: false, reason: 'unchanged', etag, llmFallback: digest.llmFallback, stats: digest.stats };
  if (!isLlmRanked(digest) && prev?.llm && now - prev.generatedAt < KEEP_LLM_DIGEST_MS) {
    return { written: false, reason: `kept previous Gemini-ranked digest (${digest.llmError ?? 'no key'})`, etag: prev.etag, stats: digest.stats };
  }
  const body = JSON.stringify(digest);
  const metadata = { etag, generatedAt: digest.generatedAt, llm: isLlmRanked(digest) };
  await Promise.all([
    env.DIGEST.put(KEY, body, { metadata }),
    env.DIGEST.put(`history:${new Date(now).toISOString().slice(0, 13)}`, body, { expirationTtl: HISTORY_TTL_S }),
  ]);
  return { written: true, etag, rankedBy: digest.rankedBy, llmError: digest.llmError, llmFallback: digest.llmFallback, sourceStatus: digest.sourceStatus, stats: digest.stats };
}

function json(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS, ...headers } });
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function serveDigest(req, env) {
  const { value, metadata } = await env.DIGEST.getWithMetadata(KEY, { type: 'text', cacheTtl: 60 });
  if (value == null) return json({ error: 'digest not built yet' }, 503, { 'retry-after': '300' });
  const headers = {
    ...CORS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'public, max-age=300, stale-while-revalidate=3600',
    'x-content-type-options': 'nosniff',
    ...(metadata?.etag && { etag: metadata.etag }),
  };
  const inm = req.headers.get('if-none-match');
  if (metadata?.etag && inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === metadata.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(req.method === 'HEAD' ? null : value, { headers });
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (pathname === '/digest.json' && (req.method === 'GET' || req.method === 'HEAD')) return serveDigest(req, env);

    if (pathname === '/healthz' && req.method === 'GET') {
      const { metadata } = await env.DIGEST.getWithMetadata(KEY, { type: 'text', cacheTtl: 60 });
      const ageMin = metadata ? Math.round((Date.now() - metadata.generatedAt) / 60_000) : null;
      // digests only change when content changes; builds run every 12h, so > 1 day means two missed builds
      return json({ ok: ageMin != null && ageMin < 24 * 60, ageMinutes: ageMin, llm: metadata?.llm ?? null }, ageMin != null && ageMin < 24 * 60 ? 200 : 503);
    }

    // Manual rebuild, e.g. right after the first deploy. Disabled unless ADMIN_TOKEN is set.
    if (pathname === '/run' && req.method === 'POST' && env.ADMIN_TOKEN) {
      if (!timingSafeEqual(req.headers.get('authorization') ?? '', `Bearer ${env.ADMIN_TOKEN}`)) return json({ error: 'unauthorized' }, 401);
      return json(await build(env));
    }

    return json({ error: 'not found' }, 404);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      build(env, controller.scheduledTime).then(
        (r) => console.log(JSON.stringify({ event: 'build', ...r })),
        (e) => { console.error(JSON.stringify({ event: 'build_failed', error: String(e?.message ?? e) })); throw e; },
      ),
    );
  },
};
