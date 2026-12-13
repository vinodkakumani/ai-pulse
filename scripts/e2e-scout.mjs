// End-to-end check of the real unpacked Tender Scout extension in Chromium.
// Gemini is mocked at the network layer: attempt 1 streams a reply that breaks a cross-field rule,
// so the run also proves the one-retry-with-error path. Usage: node scripts/e2e-scout.mjs [--shot out.png]
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdtempSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Playwright is a dev-only tool here (no package.json deps): use a local install or the global one.
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  const { execSync } = await import('node:child_process');
  ({ chromium } = createRequire(join(execSync('npm root -g').toString().trim(), 'x'))('playwright'));
}
import { execSync as sh } from 'node:child_process';
sh('bash scripts/build-scout.sh', { stdio: 'ignore' }); // copies the shared core into the extension

// Test copy of the extension with the fixture host pre-granted (headless Chrome can't click a permission prompt).
const EXT = mkdtempSync(join(tmpdir(), 'ts-ext-'));
cpSync(resolve('extensions/tender-scout'), EXT, { recursive: true });
const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('https://notice.example/*');
writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(manifest));
const shot = process.argv.includes('--shot') ? process.argv[process.argv.indexOf('--shot') + 1] : null;
const good = {
  is_tender: true, notice_type: 'tender', title: 'Cloud hosting and managed services for the regional health data platform',
  buyer: { name: 'Northshire Integrated Care Board', country: 'GB' }, reference: 'NICB-2026-0412',
  value: { amount: 1200000, currency: 'GBP', basis: 'estimated' }, deadline: '2027-01-30', location: 'Northshire, UK',
  cpv_codes: ['72317000', '72514000'],
  eligibility: ['ISO/IEC 27001 covering the services', 'Cyber Essentials Plus', 'Turnover ≥ £2.5m in each of last 2 years', 'Professional indemnity ≥ £5m', 'NHS DSPT: Standards Met'],
  requirements_source: 'listed_on_page',
  summary: 'Migrate, host and run the regional health data platform on UK public cloud with 24x7 managed service, 3+1 years.',
  fit: { score: 78, verdict: 'bid', confidence: 'high', rationale: 'Core cloud migration + managed services match; ISO 27001 and CE+ held; £1.2m is inside the typical range.', risks: ['NHS DSPT status not in profile', 'PI cover of £5m may exceed current policy'] },
};
const bad = { ...good, fit: { ...good.fit, score: 22 } }; // "bid" with 22 → violates the verdict/score rule
let calls = 0;
const bodies = [];

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'ts-')), {
  channel: 'chromium', headless: true, viewport: { width: 420, height: 900 }, deviceScaleFactor: shot ? 2 : 1,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
await ctx.route('https://generativelanguage.googleapis.com/**', async (route) => {
  calls++;
  bodies.push(JSON.parse(route.request().postData()));
  const text = JSON.stringify(calls === 1 ? bad : good);
  const parts = text.match(/[\s\S]{1,40}/g);
  const frames = parts.map((t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`);
  frames.push(`data: ${JSON.stringify({ candidates: [{ content: { parts: [] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1450, candidatesTokenCount: 310, thoughtsTokenCount: 40 } })}\n\n`);
  await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' }, body: frames.join('') });
});
await ctx.route('https://notice.example/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: readFileSync('tests/fixtures/sample-notice.html', 'utf8') }));

let [sw] = ctx.serviceWorkers();
sw ??= await ctx.waitForEvent('serviceworker');
const id = new URL(sw.url()).host;

const notice = await ctx.newPage();
await notice.goto('https://notice.example/Notice/012345-2026');
const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://notice.example/*' }))[0].id);
await sw.evaluate(() => chrome.storage.local.set({ settings: { geminiApiKey: 'test-key', model: 'gemini-3.8-flash' } }));

const panel = await ctx.newPage();
await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`);
await panel.click('#analyse');
await panel.waitForSelector('.badge.ok, .badge.fixed, .badge.bad, .banner.error:not([hidden])', { timeout: 15000 });
const out = await panel.evaluate(() => ({
  badge: document.querySelector('#badge').textContent,
  verdict: document.querySelector('#v-label').textContent,
  score: document.querySelector('#v-score').textContent,
  value: document.querySelector('#f-value').textContent,
  deadline: document.querySelector('#f-deadline').textContent,
  elig: document.querySelectorAll('#f-elig li').length,
  banner: document.querySelector('#banner').hidden ? null : document.querySelector('#banner').textContent,
  metrics: document.querySelector('.metrics').textContent,
}));
if (shot) {
  await panel.evaluate(() => { document.querySelector('#raw-wrap').open = true; });
  await panel.screenshot({ path: shot, fullPage: true });
}
await ctx.close();

console.log(JSON.stringify({ calls, ...out }, null, 2));
const retryMsg = bodies[1]?.contents?.at(-1)?.parts?.[0]?.text ?? '';
const ok = calls === 2 && /fixed on retry/.test(out.badge) && out.verdict === 'bid' && /inconsistent with verdict/.test(retryMsg) && out.elig === 5;
if (!ok) { console.error('E2E FAILED'); process.exit(1); }
console.log('E2E OK: streamed, caught the invalid reply, retried once with the error, rendered the valid brief');
