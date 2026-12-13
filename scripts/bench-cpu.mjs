// Where does a build's CPU go? Fetches each source once (network time excluded), then replays the
// cached bodies through each pipeline stage N times and reports CPU ms per run (process.cpuUsage).
//
// usage: node scripts/bench-cpu.mjs [--runs 30] [--save dir] [--load dir]
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, SOURCES } from '../src/core/config.js';
import { fetchHN } from '../src/core/sources/hn.js';
import { fetchHF } from '../src/core/sources/hf.js';
import { fetchRSS } from '../src/core/sources/rss.js';
import { scoreItems, dedupe } from '../src/core/rank.js';
import { buildDigest } from '../src/core/pipeline.js';
import { contentEtag } from '../worker/src/index.js';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = Number(arg('--runs', 30));
const save = arg('--save'), load = arg('--load');
const cfg = { ...DEFAULTS, userAgent: 'AI-Pulse-Bot/1.0 (+https://github.com/vinodkakumani/ai-pulse)' };
const now = Date.now();

// 1. capture raw bodies once
const bodies = new Map();
const fname = (u) => u.replace(/[^a-z0-9]+/gi, '_').slice(0, 80);
const capture = async (url, init) => {
  const u = String(url);
  const key = u.split('?')[0].includes('algolia') ? 'hn' : u;
  if (!bodies.has(key)) {
    if (load && existsSync(join(load, fname(key)))) bodies.set(key, readFileSync(join(load, fname(key)), 'utf8'));
    else bodies.set(key, await (await fetch(u, init)).text());
  }
  return new Response(bodies.get(key), { headers: { 'content-type': 'application/json' } });
};
await buildDigest({ fetchImpl: capture, cfg, now }); // warm-up + capture
if (save) { mkdirSync(save, { recursive: true }); for (const [k, v] of bodies) writeFileSync(join(save, fname(k)), v); }
console.log('payloads:', [...bodies].map(([k, v]) => `${k.replace(/^https?:\/\//, '').slice(0, 40)} ${(v.length / 1024).toFixed(0)} KB`).join(' | '));

// replay in 16 KB chunks, like a network body, so streaming parsers behave as they do live
const enc = new TextEncoder();
const replay = async (url) => {
  const u = String(url);
  const bytes = enc.encode(bodies.get(u.split('?')[0].includes('algolia') ? 'hn' : u));
  let off = 0;
  return new Response(new ReadableStream({
    pull(c) { if (off >= bytes.length) return c.close(); c.enqueue(bytes.subarray(off, (off += 16384))); },
  }));
};

async function cpu(label, fn) {
  for (let i = 0; i < 3; i++) await fn(); // JIT warm-up
  const t = process.cpuUsage();
  for (let i = 0; i < RUNS; i++) await fn();
  const d = process.cpuUsage(t);
  const ms = (d.user + d.system) / 1000 / RUNS;
  console.log(`${label.padEnd(28)} ${ms.toFixed(2)} ms/run`);
  return ms;
}

// cold = first-run cost, closest to a Worker isolate that just started (no JIT warm-up)
{
  const t = process.cpuUsage();
  await buildDigest({ fetchImpl: replay, cfg, now });
  const d = process.cpuUsage(t);
  console.log(`${'buildDigest (2nd run, cold-ish)'.padEnd(28)} ${((d.user + d.system) / 1000).toFixed(2)} ms`);
}
await cpu('fetchHN (parse+filter)', () => fetchHN(replay, cfg, now));
await cpu('fetchHF (parse+normalise)', () => fetchHF(replay, cfg));
for (const [k, s] of Object.entries(SOURCES)) if (s.rss) await cpu(`fetchRSS ${k}`, () => fetchRSS(replay, k, s.rss, cfg, now));
const items = [
  ...(await fetchHN(replay, cfg, now)), ...(await fetchHF(replay, cfg)),
  ...(await Promise.all(Object.entries(SOURCES).filter(([, s]) => s.rss).map(([k, s]) => fetchRSS(replay, k, s.rss, cfg, now)))).flat(),
];
await cpu(`score+dedupe (${items.length} items)`, () => dedupe(scoreItems(items, SOURCES, { halfLifeHours: 18, now })));
const digest = await buildDigest({ fetchImpl: replay, cfg, now });
await cpu('stringify + etag', async () => { JSON.stringify(digest); await contentEtag(digest); });
await cpu('buildDigest total (warm)', () => buildDigest({ fetchImpl: replay, cfg, now }));
