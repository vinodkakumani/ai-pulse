// Builds the baseline task set from live Find a Tender notices (run where the site is reachable,
// e.g. your Mac; the cloud sandbox is blocked). The notice HTML pages refuse scripted clients (403),
// so the input text is rendered from the notice's OCDS release (bench/ocds-text.js), which is what
// those pages are generated from. Gold fields are taken from the same release's structured fields. Verdict labels are added by hand
// afterwards (bench/labels.json), against the default bidder profile.
//
//   node bench/collect.mjs [--it 14] [--other 6] [--days 60] [--from-day 0] [--closed]
// --closed also takes notices whose deadline has passed; each task then carries asOf = its
// publication date, and the benchmark judges it as of that day. New tasks never repeat an id or
// a buyer already in bench/tasks, so you can top the set up in several passes.
import { writeFileSync, mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { releaseToText } from './ocds-text.js';

const arg = (k, d) => (process.argv.includes(`--${k}`) ? +process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const WANT_IT = arg('it', 14), WANT_OTHER = arg('other', 6), DAYS = arg('days', 60), FROM_DAY = arg('from-day', 0);
const CLOSED = process.argv.includes('--closed');
const BASE = 'https://www.find-tender.service.gov.uk';
const UA = { 'user-agent': 'TenderScout-bench/0.1 (research; low volume)' };
const IT_CPV = /^(72|48|302|324|50312|64212)/; // IT services, software, computer kit, networks, IT maintenance, mobile telecoms
// IT = the main CPV is IT. Item-level codes pulled in occupational health and engineering frameworks.
const isIT = (t) => IT_CPV.test(t.classification?.id ?? '');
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
const it = [], other = [];
const seen = new Set();
const taskDir = new URL('./tasks/', import.meta.url);
const existing = existsSync(taskDir) ? readdirSync(taskDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, taskDir), 'utf8'))) : [];
mkdirSync(new URL('./.cache/', import.meta.url), { recursive: true });
// --refresh: rebuild text/asOf of existing tasks from their stored release (no API calls), then exit.
if (process.argv.includes('--refresh')) {
  for (const t of existing) {
    const end = Date.parse(t.release.tender.tenderPeriod.endDate);
    t.text = releaseToText(t.release);
    t.asOf ??= end < Date.parse(t.collectedAt ?? '2026-12-13') ? londonDate(t.release.date) : t.collectedAt ?? '2026-12-13';
    writeFileSync(new URL(`${t.id}.json`, taskDir), JSON.stringify(t, null, 2));
  }
  console.log(`refreshed ${existing.length} tasks`);
  process.exit(0);
}
const haveBuyers = new Set(existing.map((t) => t.gold.buyer));
for (const t of existing) seen.add(t.id);
// The API caps a response at 50 releases and returns no cursor; one-day windows stay well under it.
const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
for (let day = FROM_DAY; day < DAYS && (it.length < WANT_IT * 3 || other.length < WANT_OTHER * 2); day++) {
  const to = now - day * 86400_000;
  const q = new URLSearchParams({ stages: 'tender', limit: '100', updatedFrom: iso(to - 86400_000), updatedTo: iso(to) });
  // Raw API pages are cached (gitignored: they still hold contact details) so reruns cost no requests.
  const cacheFile = new URL(`./.cache/fts-${iso(to).slice(0, 10)}.json`, import.meta.url);
  const cached = existsSync(cacheFile) && day > 0; // today's window is still filling: always refetch
  const pkg = cached ? JSON.parse(readFileSync(cacheFile, 'utf8')) : await get(`${BASE}/api/1.0/ocdsReleasePackages?${q}`).then((p) => (writeFileSync(cacheFile, JSON.stringify(p)), p));
  if ((pkg.releases ?? []).length >= 50) console.warn(`warning: ${pkg.releases.length} releases on day -${day}; some may be missed`);
  for (const r of pkg.releases ?? []) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const t = r.tender ?? {};
    const end = t.tenderPeriod?.endDate;
    if (!end || !r.tag?.includes('tender')) continue; // original contract notices with a deadline
    if (!CLOSED && Date.parse(end) < now + 3 * 86400_000) continue; // open only, unless --closed
    if (haveBuyers.has(r.buyer?.name)) continue;
    (isIT(t) ? it : other).push(r);
  }
  if (!cached) await sleep(600); // stay well clear of the 429 limit
}
console.log(`scanned ${seen.size - existing.length} releases: ${it.length} candidate IT, ${other.length} candidate other`);

// The repo is public: drop personal contact details (names, emails, phones) before saving anything.
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(?<![\d£€$.,/-])(?!\d{6}-20\d\d(?!\d))(?:\+44\s?(?:\(0\)\s?)?|0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}(?!\d)/g; // UK numbers
const scrub = (v) => {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (['contactPoint', 'email', 'telephone', 'faxNumber'].includes(k)) continue;
      out[k] = k === 'id' || k === 'ocid' || k === 'uri' ? x : scrub(x); // identifiers are never personal data
    }
    return out;
  }
  return typeof v === 'string' ? v.replace(EMAIL, '[email removed]').replace(PHONE, '[phone removed]') : v;
};

// Spread picks across the window instead of taking one buyer's burst of lots.
const spread = (arr, n) => {
  const seenBuyer = new Set();
  const out = [];
  for (const r of arr) if (out.length < n && !seenBuyer.has(r.buyer?.name)) { seenBuyer.add(r.buyer?.name); out.push(r); }
  return out;
};
// Total value: the tender's own, else a single lot's. Multi-lot notices without a total stay null (unscored).
const total = (t) => (t.value?.amount != null ? t.value : t.lots?.length === 1 && t.lots[0].value?.amount != null ? t.lots[0].value : null);
// Rank: a stated value in a typical SME range first (gives the verdict real bid/consider cases),
// then any stated value (so value/currency get scored), then the rest.
const rank = (r) => { const v = total(r.tender); return v && v.currency === 'GBP' && v.amount >= 20_000 && v.amount <= 3_000_000 ? 0 : v ? 1 : 2; };
const byRank = (a, b) => rank(a) - rank(b);
const chosen = [...spread(it.sort(byRank), WANT_IT), ...spread(other.sort(byRank), WANT_OTHER)].map(scrub);
mkdirSync(taskDir, { recursive: true });

for (const r of chosen) {
  const url = `${BASE}/Notice/${r.id}`;
  const text = releaseToText(r);
  const t = r.tender;
  const task = {
    id: r.id,
    url,
    title: `${t.title} - Find a Tender`,
    text,
    gold: {
      title: t.title,
      buyer: r.buyer?.name ?? null,
      amount: total(t)?.amount ?? null,
      currency: total(t)?.currency ?? null,
      deadline: londonDate(t.tenderPeriod?.endDate),
      cpv: t.classification?.id ?? null,
    },
    group: isIT(t) ? 'it' : 'other',
    collectedAt: new Date(now).toISOString().slice(0, 10),
    // The benchmark's "today" for this task: collection day for open notices, publication day for closed ones.
    asOf: Date.parse(t.tenderPeriod.endDate) < now ? londonDate(r.date) : new Date(now).toISOString().slice(0, 10),
    release: r, // kept for audit and re-rendering
  };
  writeFileSync(new URL(`./tasks/${r.id}.json`, import.meta.url), JSON.stringify(task, null, 2));
  console.log(`${r.id}  ${task.group.padEnd(5)}  ${t.classification?.id}  ${t.title.slice(0, 70)}  (${text.length} chars)`);
}
console.log(`\n${chosen.length} tasks written to bench/tasks/. Next: label verdicts in bench/labels.json, then run bench/run.mjs.`);
