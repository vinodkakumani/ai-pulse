// AI Pulse server: a cron builds the digest twice a day with the same pipeline the extension runs,
// stores it in KV, and serves it as one small JSON file with a content ETag (unchanged = 304).
import { buildDigest, tabSummary, KINDS } from '../../src/core/pipeline.js';

export const KEY = 'digest:latest';
export const STATUS_KEY = 'build:status'; // { at, failed: [tabs Gemini didn't rank] }, read by the retry cron
export const RETRY_CRON = '15 1,3,8,13,15,20 * * *'; // must equal the second cron in wrangler.jsonc (tested)
const HISTORY_TTL_S = 90 * 86400; // keep 90 days of digests for ranking evals
const KEEP_LLM_DIGEST_MS = 26 * 3600_000; // a Gemini outage shouldn't replace a good tab with a heuristic one (rides out 2 failed runs)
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
const rankedByLlm = (tab) => !!tab && !tab.llmError && tab.rankedBy !== 'heuristic';
const LIST = { news: 'items', papers: 'papers' };

/** Per-tab status of a stored digest. Digests from before `tabs` existed only have the digest-level fields. */
function tabsOf(d) {
  if (!d) return {};
  const old = { rankedBy: d.rankedBy, llmError: d.llmError, llmFallback: null, at: d.generatedAt };
  return d.tabs ?? { news: old, papers: old };
}

/**
 * Build and store. `kinds` = the tabs to rank; the rest are carried over from the stored digest.
 * A tab Gemini couldn't rank also keeps its stored Gemini ranking while that is recent enough.
 * Returns what happened, for logs and the /run endpoint.
 */
export async function build(env, now = Date.now(), fetchImpl = (u, init) => fetch(u, init), kinds = KINDS) {
  const cfg = {
    geminiApiKey: env.GEMINI_API_KEY ?? '',
    fireworksApiKey: env.FIREWORKS_API_KEY ?? '', // optional last backup: DeepSeek, when every Gemini model fails
    userAgent: env.USER_AGENT || DEFAULT_UA,
    ...(env.GEMINI_MODEL && { geminiModel: env.GEMINI_MODEL }),
  };
  const fresh = await buildDigest({ fetchImpl, cfg, now, kinds }); // throws only if every source failed
  // Read after the slow part, so a digest stored meanwhile (e.g. by /run) is the one we merge with.
  const { value, metadata: prev } = await env.DIGEST.getWithMetadata(KEY, 'text');
  const stored = value ? JSON.parse(value) : null;
  const storedTabs = tabsOf(stored);

  const digest = { ...fresh, tabs: { ...fresh.tabs } };
  const kept = [];
  for (const kind of KINDS) {
    const old = storedTabs[kind];
    const skipped = !kinds.includes(kind) && stored;
    const keepGood = !rankedByLlm(fresh.tabs[kind]) && rankedByLlm(old) && now - old.at < KEEP_LLM_DIGEST_MS;
    if (!skipped && !keepGood) continue;
    digest[LIST[kind]] = stored[LIST[kind]] ?? [];
    digest.tabs[kind] = old;
    kept.push(kind);
  }
  Object.assign(digest, tabSummary(digest.tabs));

  const failed = kinds.filter((k) => fresh.tabs[k].llmError);
  const report = { failed, kept, llmError: fresh.llmError, llmFallback: fresh.llmFallback, sourceStatus: fresh.sourceStatus, stats: fresh.stats };
  const status = env.DIGEST.put(STATUS_KEY, JSON.stringify({ at: now, failed }));

  const etag = await contentEtag(digest);
  if (prev?.etag === etag) {
    await status;
    return { written: false, reason: kept.length === KINDS.length ? 'kept previous Gemini ranking' : 'unchanged', etag, ...report };
  }
  const body = JSON.stringify(digest);
  const metadata = { etag, generatedAt: digest.generatedAt, llm: isLlmRanked(digest) };
  await Promise.all([
    status,
    env.DIGEST.put(KEY, body, { metadata }),
    env.DIGEST.put(`history:${new Date(now).toISOString().slice(0, 13)}`, body, { expirationTtl: HISTORY_TTL_S }),
  ]);
  return { written: true, etag, rankedBy: digest.rankedBy, ...report };
}

/** Rebuild only the tabs Gemini failed on in the last build. One KV read and nothing else after a good build. */
export async function retryFailed(env, now = Date.now(), fetchImpl = (u, init) => fetch(u, init)) {
  const { value } = await env.DIGEST.getWithMetadata(STATUS_KEY, 'text');
  const failed = value ? JSON.parse(value).failed : [];
  if (!failed.length) return { written: false, reason: 'nothing to retry' };
  return { retried: failed, ...(await build(env, now, fetchImpl, failed)) };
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
    const retry = controller.cron === RETRY_CRON;
    ctx.waitUntil(
      (retry ? retryFailed : build)(env, controller.scheduledTime).then(
        (r) => console.log(JSON.stringify({ event: retry ? 'retry' : 'build', ...r })),
        (e) => { console.error(JSON.stringify({ event: 'build_failed', error: String(e?.message ?? e) })); throw e; },
      ),
    );
  },
};
