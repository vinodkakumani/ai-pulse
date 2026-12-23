import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { build, retryFailed, contentEtag, KEY, STATUS_KEY, RETRY_CRON } from '../worker/src/index.js';
import { fetchHostedDigest, isDigest } from '../src/core/hosted.js';
import { nextRunAt, lastRunAt, isStale, retryDelayMinutes, nextHostedCheckAt, lastHostedCheckAt, BUILD_TIMES_UTC, RETRY_TIMES_UTC } from '../src/core/schedule.js';
import { parseFeed } from '../src/core/sources/rss.js';
import { DIGEST_SCHEMA, DEFAULTS } from '../src/core/config.js';
import { modelChain } from '../src/core/llm.js';

const NOW = Date.parse('2026-12-06T08:00:00Z');
const H = 3600_000;

// ---- in-memory KV with the subset of the Workers KV API the server uses ----
function memoryKV() {
  const m = new Map();
  return {
    m,
    async getWithMetadata(k) { const e = m.get(k); return { value: e?.value ?? null, metadata: e?.metadata ?? null }; },
    async put(k, value, opts = {}) { m.set(k, { value, metadata: opts.metadata ?? null, ttl: opts.expirationTtl }); },
  };
}

// The gateway streams (alt=sse); fakes return a generateContent body, re-framed as one SSE event.
async function asSSE(res) {
  if (!res.ok) return res;
  const body = await res.json();
  body.candidates[0].finishReason ??= 'STOP';
  return new Response(`data: ${JSON.stringify(body)}\n\n`, { status: 200 });
}

// minimal network: one HN story, one HF paper, empty feeds, Gemini optional
function net({ gemini } = {}) {
  return async (url, init) => {
    const u = String(url);
    const ua = new Headers(init?.headers).get('user-agent');
    if (!u.startsWith('https://generativelanguage')) assert.match(ua ?? '', /AI-Pulse-Bot/, `UA on ${u}`);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.startsWith('https://hn.algolia.com')) return json({ hits: [{ objectID: '1', title: 'Open-weight LLM beats GPT-6', url: 'https://x.com/a', points: 500, num_comments: 80, created_at_i: (NOW - H) / 1000 }] });
    if (u.startsWith('https://huggingface.co')) return json([{ paper: { id: '2612.00001', title: 'Sparse attention', upvotes: 50 } }]);
    if (u.startsWith('https://generativelanguage')) return asSSE(await gemini(JSON.parse(init.body), /models\/([^:]+):/.exec(u)[1]));
    return new Response('<rss></rss>');
  };
}
const geminiOk = (body) => {
  const ids = JSON.parse(body.contents[0].parts[0].text.split('\n').find((l) => l.startsWith('['))).map((c) => c.id);
  const picks = ids.map((id) => ({ id, headline: 'H ' + id, summary: 's', why: 'w', category: 'research' }));
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ picks }) }] } }] }));
};

test('server: builds, stores latest + history, and skips unchanged content', async () => {
  const env = { DIGEST: memoryKV(), GEMINI_API_KEY: 'k' };
  const r1 = await build(env, NOW, net({ gemini: geminiOk }));
  assert.equal(r1.written, true);
  const stored = env.DIGEST.m.get(KEY);
  assert.equal(stored.metadata.etag, r1.etag);
  assert.equal(stored.metadata.llm, true);
  assert.ok(env.DIGEST.m.has('history:2026-12-06T08'));
  assert.equal(env.DIGEST.m.get('history:2026-12-06T08').ttl, 90 * 86400);

  const r2 = await build(env, NOW + 10 * 60_000, net({ gemini: geminiOk }));
  assert.deepEqual([r2.written, r2.reason], [false, 'unchanged'], 'same picks an hour later = no KV write, clients keep their 304');
});

test('server: a Gemini outage keeps the previous Gemini-ranked digest for up to 26h', async () => {
  const env = { DIGEST: memoryKV(), GEMINI_API_KEY: 'k' };
  await build(env, NOW, net({ gemini: geminiOk }));
  const down = net({ gemini: () => new Response('boom', { status: 500 }) });
  const r = await build(env, NOW + H, down);
  assert.equal(r.written, false);
  assert.match(r.reason, /kept previous/);
  const late = await build(env, NOW + 27 * H, down);
  assert.equal(late.written, true, 'after 26h a fresh heuristic digest beats a stale smart one');
});

test('server: with the main model down, a backup ranks and the digest still counts as Gemini-ranked', async () => {
  const env = { DIGEST: memoryKV(), GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-3.8-flash' };
  const r = await build(env, NOW, net({ gemini: (body, model) => (model === 'gemini-3.8-flash' ? new Response('busy', { status: 503 }) : geminiOk(body)) }));
  assert.equal(r.rankedBy, 'gemini-3.5-flash-lite');
  assert.equal(r.llmError, null);
  assert.match(r.llmFallback, /gemini-3.8-flash overloaded/);
  assert.equal(env.DIGEST.m.get(KEY).metadata.llm, true);
});

// Which tab a Gemini request is for, from its system prompt.
const tabOf = (body) => (/research editor/.test(body.systemInstruction.parts[0].text) ? 'papers' : 'news');
const failing = (...tabs) => (body) => (tabs.includes(tabOf(body)) ? new Response('busy', { status: 503 }) : geminiOk(body));
const latest = (env) => JSON.parse(env.DIGEST.m.get(KEY).value);

test('server: a failed tab is retried alone, and the good tab is left as it was', async () => {
  const env = { DIGEST: memoryKV(), GEMINI_API_KEY: 'k' };
  const r1 = await build(env, NOW, net({ gemini: failing('news') }));
  assert.deepEqual([r1.written, r1.failed], [true, ['news']]);
  assert.match(latest(env).llmError, /^news: /);
  const papers = latest(env).papers;

  const asked = [];
  const r2 = await retryFailed(env, NOW + H, net({ gemini: (b) => { asked.push(tabOf(b)); return geminiOk(b); } }));
  assert.deepEqual(asked, ['news'], 'one Gemini call, for the tab that failed');
  assert.deepEqual([r2.written, r2.failed], [true, []]);
  assert.equal(latest(env).llmError, null, 'the banner goes away');
  assert.match(latest(env).items[0].headline, /^H /);
  assert.deepEqual(latest(env).papers, papers);

  const r3 = await retryFailed(env, NOW + 2 * H, () => assert.fail('no network after a good build'));
  assert.equal(r3.reason, 'nothing to retry');
});

test('server: a retry that fails again never downgrades, and stays queued', async () => {
  const env = { DIGEST: memoryKV(), GEMINI_API_KEY: 'k' };
  await build(env, NOW, net({ gemini: geminiOk }));
  const good = env.DIGEST.m.get(KEY).value;
  await build(env, NOW + H, net({ gemini: failing('news', 'papers') }));
  const r = await retryFailed(env, NOW + 2 * H, net({ gemini: failing('news', 'papers') }));
  assert.deepEqual([r.written, r.failed], [false, ['news', 'papers']]);
  assert.equal(env.DIGEST.m.get(KEY).value, good);
  assert.deepEqual(JSON.parse(env.DIGEST.m.get(STATUS_KEY).value).failed, ['news', 'papers']);
});

test('server: when one tab fails, the other tab still updates and the failed one keeps its last good ranking', async () => {
  const env = { DIGEST: memoryKV(), GEMINI_API_KEY: 'k' };
  await build(env, NOW, net({ gemini: geminiOk }));
  const renamed = async (body) => {
    if (tabOf(body) === 'papers') return new Response('busy', { status: 503 });
    return new Response((await geminiOk(body).text()).replaceAll('H hn', 'New hn'));
  };
  const r = await build(env, NOW + H, net({ gemini: renamed }));
  assert.deepEqual([r.written, r.failed, r.kept], [true, ['papers'], ['papers']]);
  const d = latest(env);
  assert.match(d.items[0].headline, /^New /);
  assert.match(d.papers[0].headline, /^H /);
  assert.equal(d.llmError, null, 'both tabs show a Gemini ranking, so no banner');
  assert.equal(d.tabs.papers.at, NOW, 'the 26h limit counts from when Gemini really ranked it');
});

test('server: a stored digest from before per-tab status still merges', async () => {
  const env = { DIGEST: memoryKV(), GEMINI_API_KEY: 'k' };
  await build(env, NOW, net({ gemini: geminiOk }));
  const { tabs, ...old } = latest(env);
  env.DIGEST.m.get(KEY).value = JSON.stringify(old);
  const r = await build(env, NOW + H, net({ gemini: failing('news', 'papers') }));
  assert.deepEqual([r.written, r.kept], [false, ['news', 'papers']]);
});

test('server: only the retry cron takes the retry path', async () => {
  const env = { DIGEST: memoryKV() };
  let done;
  await worker.scheduled({ cron: RETRY_CRON, scheduledTime: NOW }, env, { waitUntil: (p) => { done = p; } });
  await done;
  assert.equal(env.DIGEST.m.size, 0, 'no status yet, so nothing is fetched or written');
});

test('server: Gemini requests ask for low thinking; a 400 retries without it', async () => {
  const bodies = [];
  const gemini = (body) => {
    bodies.push(body);
    if (body.generationConfig.thinkingConfig) return new Response('unknown field thinkingConfig', { status: 400 });
    return geminiOk(body);
  };
  const r = await build({ DIGEST: memoryKV(), GEMINI_API_KEY: 'k' }, NOW, net({ gemini }));
  assert.equal(r.llmError, null);
  assert.equal(bodies[0].generationConfig.thinkingConfig.thinkingLevel, 'low');
  assert.ok(bodies.some((b) => !b.generationConfig.thinkingConfig), 'retry drops thinkingConfig');
});

test('server: /digest.json serves CORS JSON with ETag, 304 on match, 503 before first build', async () => {
  const env = { DIGEST: memoryKV() };
  const get = (headers = {}, method = 'GET', path = '/digest.json') => worker.fetch(new Request(`https://w.dev${path}`, { method, headers }), env);

  assert.equal((await get()).status, 503);
  await build(env, NOW, net());
  const res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('access-control-expose-headers'), /etag/);
  const etag = res.headers.get('etag');
  assert.ok(isDigest(await res.json()));

  assert.equal((await get({ 'if-none-match': etag })).status, 304);
  assert.equal((await get({ 'if-none-match': `W/${etag}` })).status, 304, 'weak validators from proxies still match');
  assert.equal((await get({ 'if-none-match': '"stale"' })).status, 200);

  const pre = await get({}, 'OPTIONS');
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-headers'), /if-none-match/);
  assert.equal((await get({}, 'GET', '/nope')).status, 404);
});

test('server: /run needs ADMIN_TOKEN and the right bearer', async () => {
  const env = { DIGEST: memoryKV() };
  const run = (auth) => worker.fetch(new Request('https://w.dev/run', { method: 'POST', headers: auth ? { authorization: auth } : {} }), env);
  assert.equal((await run('Bearer x')).status, 404, 'disabled without a token');
  env.ADMIN_TOKEN = 'secret';
  assert.equal((await run('Bearer nope!')).status, 401);
});

test('contentEtag ignores timestamps', async () => {
  const d = { items: [{ id: 'a' }], papers: [] };
  assert.equal(await contentEtag({ ...d, generatedAt: 1 }), await contentEtag({ ...d, generatedAt: 2 }));
  assert.notEqual(await contentEtag(d), await contentEtag({ items: [{ id: 'b' }], papers: [] }));
});

// ---- extension-side client ----
test('hosted client: sends If-None-Match, handles 304, rejects junk', async () => {
  let seen;
  const f = async (_u, init) => { seen = new Headers(init.headers).get('if-none-match'); return new Response(null, { status: 304 }); };
  assert.deepEqual(await fetchHostedDigest(f, 'https://w.dev/digest.json', { etag: '"e1"' }), { notModified: true, etag: '"e1"' });
  assert.equal(seen, '"e1"');

  const ok = async () => new Response(JSON.stringify({ generatedAt: 1, items: [], papers: [] }), { headers: { etag: '"e2"' } });
  assert.equal((await fetchHostedDigest(ok, 'https://w.dev/d')).etag, '"e2"');
  await assert.rejects(fetchHostedDigest(async () => new Response('{"oops":1}'), 'https://w.dev/d'), /Malformed/);
  await assert.rejects(fetchHostedDigest(async () => new Response('', { status: 503 }), 'https://w.dev/d'), /HTTP 503/);
});

test('schedule: next/last run are wall-clock and DST-safe', () => {
  // Built from local-time components so it holds in any TZ the tests run in.
  const now = new Date(2026, 2, 7, 12, 0); // around the US spring-forward weekend
  const next = new Date(nextRunAt(8, now));
  assert.deepEqual([next.getDate(), next.getHours()], [8, 8]);
  const later = new Date(nextRunAt(8, next));
  assert.deepEqual([later.getDate(), later.getHours(), later.getMinutes()], [9, 8, 0], 'still 8:00 local the day after');
  assert.equal(new Date(lastRunAt(8, now)).getHours(), 8);
  assert.ok(lastRunAt(8, now) <= now.getTime());
});

test('schedule: staleness and backoff', () => {
  const digest = { schema: DIGEST_SCHEMA, generatedAt: NOW - 2 * H };
  assert.ok(isStale({ digest: null, mode: 'hosted', schema: DIGEST_SCHEMA }));
  assert.ok(isStale({ digest: { ...digest, schema: -1 }, mode: 'hosted', checkedAt: NOW, schema: DIGEST_SCHEMA, now: NOW }));
  // NOW is 08:00 UTC: the last post-build check was 00:35 UTC today
  assert.ok(!isStale({ digest, mode: 'hosted', checkedAt: Date.parse('2026-12-06T00:40:00Z'), schema: DIGEST_SCHEMA, now: NOW }));
  assert.ok(isStale({ digest, mode: 'hosted', checkedAt: Date.parse('2026-12-06T00:30:00Z'), schema: DIGEST_SCHEMA, now: NOW }), 'checked before the 00:30 build');
  // 01:15 and 03:15 UTC retries: only worth a look when the digest on hand came from a failed build
  const checked = { mode: 'hosted', checkedAt: Date.parse('2026-12-06T00:40:00Z'), schema: DIGEST_SCHEMA, now: Date.parse('2026-12-06T01:30:00Z') };
  assert.ok(isStale({ ...checked, digest: { ...digest, llmError: 'news: x' } }));
  assert.ok(!isStale({ ...checked, digest }));
  const at = new Date(2026, 11, 6, 9, 0).getTime();
  assert.ok(isStale({ digest: { ...digest, generatedAt: at - 2 * H }, mode: 'local', runHour: 8, schema: DIGEST_SCHEMA, now: at }), 'missed the 8:00 run');
  assert.ok(!isStale({ digest: { ...digest, generatedAt: at - 30 * 60_000 }, mode: 'local', runHour: 8, schema: DIGEST_SCHEMA, now: at }));
  assert.deepEqual([0, 1, 2, 3, 9].map(retryDelayMinutes), [1, 5, 15, 60, 60]);
});

test('RSS: escaped HTML in descriptions is stripped and links are decoded once', () => {
  const xml = `<rss><item><title>T</title><link>https://e.com/a?x=1&amp;amp;y=2</link>
    <pubDate>Sat, 05 Dec 2026 09:00:00 GMT</pubDate><description>&lt;p&gt;Hello &lt;b&gt;world&lt;/b&gt;&lt;/p&gt;</description></item></rss>`;
  const [i] = parseFeed(xml);
  assert.equal(i.desc, 'Hello world');
  assert.equal(i.link, 'https://e.com/a?x=1&amp;y=2', '&amp;amp; is one literal &amp;, not &');
});

test('hosted checks land just after each server build, in UTC', () => {
  assert.equal(new Date(nextHostedCheckAt(Date.parse('2026-12-06T08:00:00Z'))).toISOString(), '2026-12-06T12:35:00.000Z');
  assert.equal(new Date(nextHostedCheckAt(Date.parse('2026-12-06T23:00:00Z'))).toISOString(), '2026-12-07T00:35:00.000Z');
  assert.equal(new Date(nextHostedCheckAt(Date.parse('2026-12-31T13:00:00Z'))).toISOString(), '2027-01-01T00:35:00.000Z', 'year rollover');
  assert.equal(new Date(lastHostedCheckAt(Date.parse('2026-12-06T00:10:00Z'))).toISOString(), '2026-12-05T12:35:00.000Z');
  assert.equal(nextHostedCheckAt(NOW, 60_000) - nextHostedCheckAt(NOW), 60_000, 'jitter is added');
});

test('worker cron matches the build times clients expect', async () => {
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8');
  const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  const times = (c) => { const [m, h] = c.split(' '); return h.split(',').map((x) => [Number(x), Number(m)]); };
  const [builds, retries] = cfg.triggers.crons;
  assert.deepEqual(times(builds), BUILD_TIMES_UTC);
  assert.deepEqual(times(retries), RETRY_TIMES_UTC);
  assert.equal(retries, RETRY_CRON, 'the Worker tells the two crons apart by this string');
});

test('worker model order: Flash-Lite, 3.8 Flash, 3.6 Flash, then DeepSeek', async () => {
  const { readFile } = await import('node:fs/promises');
  const cfg = JSON.parse((await readFile(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(modelChain({ ...DEFAULTS, geminiModel: cfg.vars.GEMINI_MODEL, geminiApiKey: 'g', fireworksApiKey: 'f' }), [
    'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash', 'accounts/fireworks/models/deepseek-v4p1-flash',
  ]);
});

test('streaming RSS stops after the window and cancels the download', async () => {
  const day = 24 * H;
  const item = (i, age) => `<item><title>Post ${i}</title><link>https://e.com/${i}</link><pubDate>${new Date(NOW - age).toUTCString()}</pubDate><content:encoded><![CDATA[${'x'.repeat(5000)}]]></content:encoded></item>`;
  const xml = `<rss><channel><title>t</title>${[item(1, H), item(2, day), ...Array.from({ length: 40 }, (_, i) => item(i + 3, 10 * day))].join('')}</channel></rss>`;
  const bytes = new TextEncoder().encode(xml);
  let off = 0, pulls = 0, cancelled = false;
  const body = new ReadableStream({
    pull(c) { pulls++; if (off >= bytes.length) return c.close(); c.enqueue(bytes.subarray(off, (off += 4096))); },
    cancel() { cancelled = true; },
  });
  const { readFeed } = await import('../src/core/sources/rss.js');
  const out = await readFeed(new Response(body), { cutoff: NOW - 3 * day });
  assert.deepEqual(out.map((i) => i.title), ['Post 1', 'Post 2']);
  assert.ok(cancelled, 'rest of the feed is not downloaded');
  assert.ok(pulls < bytes.length / 4096 / 2, `read ${pulls} of ${Math.ceil(bytes.length / 4096)} chunks`);
});

test('streaming RSS handles items split across chunks, and multi-byte characters', async () => {
  const xml = `<rss><channel><item><title>Café — naïve 🤖</title><link>https://e.com/a</link><pubDate>${new Date(NOW).toUTCString()}</pubDate></item></channel></rss>`;
  const bytes = new TextEncoder().encode(xml);
  let off = 0;
  const body = new ReadableStream({ pull(c) { if (off >= bytes.length) return c.close(); c.enqueue(bytes.subarray(off, (off += 7))); } });
  const { readFeed } = await import('../src/core/sources/rss.js');
  const [it] = await readFeed(new Response(body), { cutoff: 0 });
  assert.equal(it.title, 'Café — naïve 🤖');
});
