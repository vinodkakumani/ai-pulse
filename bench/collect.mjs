// Builds the baseline task set from live Find a Tender notices (run where the site is reachable,
// e.g. your Mac; the cloud sandbox is blocked). The notice HTML pages refuse scripted clients (403),
// so the input text is rendered from the notice's OCDS release (bench/ocds-text.js), which is what
// those pages are generated from. Gold fields are taken from the same release's structured fields. Verdict labels are added by hand
// afterwards (bench/labels.json), against the default bidder profile.
//
//   node bench/collect.mjs [--it 14] [--other 6] [--days 60]
import { writeFileSync, mkdirSync } from 'node:fs';
import { releaseToText } from './ocds-text.js';

const arg = (k, d) => (process.argv.includes(`--${k}`) ? +process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const WANT_IT = arg('it', 14), WANT_OTHER = arg('other', 6), DAYS = arg('days', 60);
const BASE = 'https://www.find-tender.service.gov.uk';
const UA = { 'user-agent': 'TenderScout-bench/0.1 (research; low volume)' };
const IT_CPV = /^(72|48|302|324|50312|64212)/; // IT services, software, computer kit, networks, IT maintenance, mobile telecoms
// IT if the main CPV or any item's CPV is IT (some notices only classify their items).
const isIT = (t) => [t.classification, ...(t.items ?? []).flatMap((i) => [i.classification, ...(i.additionalClassifications ?? [])])].some((c) => IT_CPV.test(c?.id ?? ''));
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
// The API caps a response at ~50 releases and returns no cursor, so walk back one day at a time.
const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
for (let day = 0; day < DAYS && (it.length < WANT_IT * 2 || other.length < WANT_OTHER * 2); day++) {
  for (let h = 0; h < 24; h += 6) { // 6-hour windows keep each response under the cap
    const to = now - day * 86400_000 - h * 3600_000;
    const q = new URLSearchParams({ stages: 'tender', limit: '100', updatedFrom: iso(to - 6 * 3600_000), updatedTo: iso(to) });
    const pkg = await get(`${BASE}/api/1.0/ocdsReleasePackages?${q}`);
    if ((pkg.releases ?? []).length >= 50) console.warn(`warning: ${pkg.releases.length} releases in one 6h window; some may be missed`);
    for (const r of pkg.releases ?? []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const t = r.tender ?? {};
      const end = t.tenderPeriod?.endDate;
      if (!end || Date.parse(end) < now + 3 * 86400_000) continue; // still open, so verdicts are meaningful
      if (!r.tag?.includes('tender')) continue; // original contract notices, not updates
      (isIT(t) ? it : other).push(r);
    }
    await sleep(300);
  }
}
console.log(`scanned ${seen.size} releases: ${it.length} open IT, ${other.length} open other`);

// The repo is public: drop personal contact details (names, emails, phones) before saving anything.
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(?<![\d£€$.,/-])(?:\+44\s?(?:\(0\)\s?)?|0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}(?!\d)/g; // UK numbers
const scrub = (v) => {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!['contactPoint', 'email', 'telephone', 'faxNumber'].includes(k)) out[k] = scrub(x);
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
// Prefer notices that state a value, so the value/currency fields get scored on most tasks.
const byValue = (a, b) => (total(b.tender) ? 1 : 0) - (total(a.tender) ? 1 : 0);
const chosen = [...spread(it.sort(byValue), WANT_IT), ...spread(other.sort(byValue), WANT_OTHER)].map(scrub);
mkdirSync(new URL('./tasks/', import.meta.url), { recursive: true });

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
    collectedAt: new Date(now).toISOString().slice(0, 10), // the benchmark's "today": keeps deadline rules reproducible
    release: r, // kept for audit and re-rendering
  };
  writeFileSync(new URL(`./tasks/${r.id}.json`, import.meta.url), JSON.stringify(task, null, 2));
  console.log(`${r.id}  ${task.group.padEnd(5)}  ${t.classification?.id}  ${t.title.slice(0, 70)}  (${text.length} chars)`);
}
console.log(`\n${chosen.length} tasks written to bench/tasks/. Next: label verdicts in bench/labels.json, then run bench/run.mjs.`);
