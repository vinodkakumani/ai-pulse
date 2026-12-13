// Builds the baseline task set from live Find a Tender notices (run where the site is reachable,
// e.g. your Mac; the cloud sandbox is blocked). Gold fields come from the notice's own OCDS data,
// so they are the buyer's published values, not model output. Verdict labels are added by hand
// afterwards (bench/labels.json), against the default bidder profile.
//
//   node bench/collect.mjs [--it 14] [--other 6] [--days 10]
import { writeFileSync, mkdirSync } from 'node:fs';
import { htmlToText } from './html-text.js';

const arg = (k, d) => (process.argv.includes(`--${k}`) ? +process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const WANT_IT = arg('it', 14), WANT_OTHER = arg('other', 6), DAYS = arg('days', 10);
const BASE = 'https://www.find-tender.service.gov.uk';
const UA = { 'user-agent': 'TenderScout-bench/0.1 (research; low volume)' };
const IT_CPV = /^(72|48|302|324|50312|79342)/; // IT services, software, computer equipment, networks
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, as = 'json') {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, { headers: UA });
    if (res.status === 429 || res.status === 503) { await sleep((+res.headers.get('retry-after') || 5) * 1000); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return as === 'json' ? res.json() : res.text();
  }
  throw new Error(`gave up on ${url}`);
}

const londonDate = (iso) => (iso ? iso.slice(0, 10) : null); // FTS timestamps carry the UK offset already
const now = Date.now();
const from = new Date(now - DAYS * 86400_000).toISOString().slice(0, 19);
const it = [], other = [];
let cursor = null, pages = 0;
do {
  const q = new URLSearchParams({ stages: 'tender', limit: '100', updatedFrom: from });
  if (cursor) q.set('cursor', cursor);
  const pkg = await get(`${BASE}/api/1.0/ocdsReleasePackages?${q}`);
  for (const r of pkg.releases ?? []) {
    const t = r.tender ?? {};
    const end = t.tenderPeriod?.endDate;
    if (!end || Date.parse(end) < now + 3 * 86400_000) continue; // still open, so verdicts are meaningful
    if (!r.tag?.includes('tender')) continue; // original contract notices, not updates
    const cpv = t.classification?.id ?? '';
    (IT_CPV.test(cpv) ? it : other).push(r);
  }
  cursor = pkg.links?.next ? new URL(pkg.links.next).searchParams.get('cursor') : pkg.cursor ?? pkg.nextCursor ?? null;
  pages++;
} while (cursor && pages < 15 && (it.length < WANT_IT * 2 || other.length < WANT_OTHER * 2));

// Spread picks across the window instead of taking one buyer's burst of lots.
const spread = (arr, n) => {
  const seenBuyer = new Set();
  const out = [];
  for (const r of arr) if (out.length < n && !seenBuyer.has(r.buyer?.name)) { seenBuyer.add(r.buyer?.name); out.push(r); }
  return out;
};
const chosen = [...spread(it, WANT_IT), ...spread(other, WANT_OTHER)];
mkdirSync(new URL('./tasks/', import.meta.url), { recursive: true });

for (const r of chosen) {
  const url = `${BASE}/Notice/${r.id}`;
  const html = await get(url, 'text');
  const text = htmlToText(html);
  const t = r.tender;
  const task = {
    id: r.id,
    url,
    title: `${t.title} - Find a Tender`,
    text,
    gold: {
      title: t.title,
      buyer: r.buyer?.name ?? null,
      amount: t.value?.amount ?? t.value?.amountGross ?? null,
      currency: t.value?.currency ?? null,
      deadline: londonDate(t.tenderPeriod?.endDate),
      cpv: t.classification?.id ?? null,
    },
    group: IT_CPV.test(t.classification?.id ?? '') ? 'it' : 'other',
  };
  writeFileSync(new URL(`./tasks/${r.id}.json`, import.meta.url), JSON.stringify(task, null, 2));
  console.log(`${r.id}  ${task.group.padEnd(5)}  ${t.classification?.id}  ${t.title.slice(0, 70)}  (${text.length} chars)`);
  await sleep(400);
}
console.log(`\n${chosen.length} tasks written to bench/tasks/. Next: label verdicts in bench/labels.json, then run bench/run.mjs.`);
