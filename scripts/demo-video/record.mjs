// Records the AI Pulse demo video: the real extension (unpacked from this repo) driven by
// Playwright in headless Chromium, fed the live shared digest, with title/architecture cards
// and on-screen captions. Output: 1920×1080, 30 fps, H.264 MP4 (no audio track).
//
//   npm i --no-save playwright && npx playwright install chromium   # once; ffmpeg must be on PATH
//   node scripts/demo-video/record.mjs                    # fetches the live digest
//   node scripts/demo-video/record.mjs --digest d.json    # or replays a saved one
//   options: --out video/ai-pulse-demo.mp4  --keep-frames (debug)
//
// The digest request from the extension's service worker is answered by Playwright with that
// JSON, so the popup shows exactly what users see right now, and nothing else is mocked.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { HOSTED_DIGEST_URL } from '../../src/core/config.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  try { ({ chromium } = createRequire(path.join(process.env.NODE_PATH ?? '', 'x'))('playwright')); } catch {
    console.error('Playwright not found. Run: npm i --no-save playwright && npx playwright install chromium');
    process.exit(1);
  }
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const W = 1920, H = 1080, FPS = 30;

const { values: args } = parseArgs({ options: {
  digest: { type: 'string' },
  out: { type: 'string', default: path.join(ROOT, 'video', 'ai-pulse-demo.mp4') },
} });

// ── data ─────────────────────────────────────────────────────────────────────────────────────
const digestText = args.digest
  ? await fs.readFile(args.digest, 'utf8')
  : await fetch(HOSTED_DIGEST_URL).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); });
const digest = JSON.parse(digestText);
if (digest.llmError || !digest.items?.length || !digest.items.every((i) => i.summary)) {
  throw new Error(`Digest isn't demo-ready (llmError=${digest.llmError}, items=${digest.items?.length}). Wait for a healthy build.`);
}
const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'manifest.json'), 'utf8'));
const cardData = {
  version: manifest.version.split('.').slice(0, 2).join('.'),
  perms: manifest.permissions.join(', '),
  model: digest.rankedBy,
  counts: Object.fromEntries(Object.entries(digest.sourceStatus).map(([k, s]) => [k, s.count])),
};
const nSources = Object.values(digest.sourceStatus).filter((s) => s.ok).length;
const merged = digest.items.findIndex((i) => i.also?.length); // a story several sources covered

// ── browser ──────────────────────────────────────────────────────────────────────────────────
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-pulse-demo-'));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: W, height: H }, deviceScaleFactor: 1,
  colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Kolkata',
  args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`, '--hide-scrollbars', '--font-render-hinting=none'],
});
await ctx.route(HOSTED_DIGEST_URL.replace(/[^/]+$/, '**'), (r) => r.fulfill({
  status: 200, contentType: 'application/json', body: digestText,
  headers: { etag: '"demo"', 'access-control-allow-origin': '*' },
}));
const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
// Wait for the install-time refresh to store the digest (same code path as a real install).
for (let i = 0; i < 50; i++) {
  if (await sw.evaluate(async () => !!(await chrome.storage.local.get('digest')).digest)) break;
  await new Promise((r) => setTimeout(r, 100));
}
const page = ctx.pages()[0] ?? await ctx.newPage();
const cdp = await ctx.newCDPSession(page);

// ── capture: CDP screencast → constant 30 fps stream into ffmpeg ─────────────────────────────
await fs.mkdir(path.dirname(args.out), { recursive: true });
const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-r', String(FPS),
  '-movflags', '+faststart', args.out], { stdio: ['pipe', 'inherit', 'inherit'] });
const ffDone = new Promise((res, rej) => ff.on('close', (c) => (c ? rej(new Error(`ffmpeg exited ${c}`)) : res())));
let last = null, written = 0, t0 = 0;
cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
  last = Buffer.from(data, 'base64');
  cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
const startCast = () => cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
const stopCast = () => cdp.send('Page.stopScreencast').catch(() => {});
let ticker;
function startClock() {
  t0 = performance.now();
  ticker = setInterval(() => {
    if (!last) return;
    const due = Math.floor(((performance.now() - t0) / 1000) * FPS);
    while (written < due) { ff.stdin.write(last); written++; }
  }, 1000 / FPS / 2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── staging: dresses extension pages with a backdrop, captions and a visible cursor ──────────
const STAGE_CSS = `
  html { background: radial-gradient(1200px 800px at 18% 12%, #2a1a10 0%, transparent 60%), radial-gradient(900px 700px at 90% 100%, #1c1410 0%, transparent 60%), #0f0e0d !important; width: ${W}px; height: ${H}px; overflow: hidden; }
  body.__app { position: absolute; left: 230px; top: 64px; margin: 0; border-radius: 14px; overflow: auto; box-shadow: 0 30px 80px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.06); }
  body.__app::-webkit-scrollbar { display: none; }
  .__cap { position: fixed; left: 1010px; top: 0; height: ${H}px; width: 790px; display: flex; flex-direction: column; justify-content: center; font-family: Inter, system-ui, sans-serif; color: #f4f1ec; -webkit-font-smoothing: antialiased; z-index: 99; }
  .__cap .e { font-size: 22px; font-weight: 650; letter-spacing: .14em; text-transform: uppercase; color: #e8590c; margin: 0 0 20px; }
  .__cap .t { font-size: 66px; line-height: 1.06; letter-spacing: -.03em; font-weight: 740; margin: 0; }
  .__cap .s { font-size: 30px; line-height: 1.45; color: #a49d92; margin: 26px 0 0; }
  .__cap > div { transition: opacity .45s ease, transform .45s ease; }
  .__cap > div.out { opacity: 0; transform: translateY(14px); }
  .__cursor { position: fixed; left: 0; top: 0; z-index: 100; pointer-events: none; transition: transform .75s cubic-bezier(.45,.05,.2,1); filter: drop-shadow(0 2px 3px rgba(0,0,0,.45)); }
  .__cursor .r { position: absolute; left: -16px; top: -16px; width: 32px; height: 32px; border-radius: 50%; border: 3px solid #e8590c; opacity: 0; }
  .__cursor .r.go { animation: __ring .5s ease-out; }
  @keyframes __ring { from { opacity: 1; transform: scale(.4); } to { opacity: 0; transform: scale(1.6); } }
  .__glow { outline: 3px solid #e8590c; outline-offset: 2px; border-radius: 10px; transition: outline-color .3s; }
  .__fade { position: fixed; inset: 0; background: #0f0e0d; z-index: 101; pointer-events: none; transition: opacity .5s ease; }
`;
const CURSOR_SVG = '<svg width="30" height="38" viewBox="0 0 30 38"><path d="M2 2 L2 30 L9.5 23 L14.5 35 L19.5 33 L14.5 21.5 L25 21.5 Z" fill="#fff" stroke="#111" stroke-width="2" stroke-linejoin="round"/></svg>';
let cursor = { x: W / 2, y: H + 40 };

async function dress(zoom, extraCss = '') {
  await page.addStyleTag({ content: STAGE_CSS + extraCss });
  await page.evaluate(({ zoom, svg, cursor }) => {
    document.body.classList.add('__app');
    document.body.style.zoom = zoom;
    const html = document.documentElement;
    const cap = Object.assign(document.createElement('div'), { className: '__cap' });
    cap.innerHTML = '<div class="out"><p class="e"></p><p class="t"></p><p class="s"></p></div>';
    const cur = Object.assign(document.createElement('div'), { className: '__cursor' });
    cur.innerHTML = svg + '<div class="r"></div>';
    cur.style.transition = 'none';
    cur.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
    const fade = Object.assign(document.createElement('div'), { className: '__fade' });
    html.append(cap, cur, fade);
    requestAnimationFrame(() => { cur.style.transition = ''; fade.style.opacity = '0'; });
  }, { zoom: String(zoom), svg: CURSOR_SVG, cursor });
}

async function caption(e, t, s) {
  await page.evaluate(() => document.querySelector('.__cap > div').classList.add('out'));
  await sleep(450);
  await page.evaluate(([e, t, s]) => {
    const d = document.querySelector('.__cap > div');
    d.querySelector('.e').textContent = e; d.querySelector('.t').textContent = t; d.querySelector('.s').textContent = s;
    d.classList.remove('out');
  }, [e, t, s]);
  await sleep(500);
}

async function moveTo(locator, { dx = 0.5, dy = 0.5 } = {}) {
  const b = await locator.boundingBox();
  if (!b) throw new Error(`no box for ${locator}`);
  const x = b.x + b.width * dx, y = b.y + b.height * dy;
  cursor = { x, y };
  await page.evaluate(({ x, y }) => { document.querySelector('.__cursor').style.transform = `translate(${x}px, ${y}px)`; }, { x, y });
  await page.mouse.move(x, y, { steps: 12 }); // real hover states
  await sleep(800);
}

async function click(locator) {
  await moveTo(locator);
  await page.evaluate(() => { const r = document.querySelector('.__cursor .r'); r.classList.remove('go'); void r.offsetWidth; r.classList.add('go'); });
  await locator.click();
  await sleep(350);
}

async function glow(locator, on = true) {
  await locator.evaluate((el, on) => el.classList.toggle('__glow', on), on);
}

async function fadeOut() {
  await page.evaluate(() => { const f = document.querySelector('.__fade') ?? Object.assign(document.documentElement.appendChild(document.createElement('div')), { className: '__fade' }); f.style.cssText = 'position:fixed;inset:0;background:#0f0e0d;z-index:101;transition:opacity .5s;opacity:0'; requestAnimationFrame(() => (f.style.opacity = '1')); });
  await sleep(600);
}

// cast=false keeps the previous (faded-out) frame on screen until the page is dressed.
async function go(url, { cast = true } = {}) {
  await stopCast();
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  if (cast) await startCast();
}

const card = (scene) => `${pathToFileURL(path.join(HERE, 'stage.html'))}?scene=${scene}&data=${encodeURIComponent(JSON.stringify(cardData))}`;
async function showCard(scene, ms) {
  await go(card(scene));
  await sleep(ms);
  await fadeOut();
}

// ── the film ─────────────────────────────────────────────────────────────────────────────────
// Prime the first page before the clock starts so the video doesn't open on a blank frame.
await go(card('title'));
startClock();
await sleep(4800);
await fadeOut();

await showCard('install', 6500);

// Popup: news
const popupUrl = `chrome-extension://${extId}/src/popup/popup.html`;
await go(popupUrl, { cast: false });
await page.locator('.card').first().waitFor();
await dress(1.55);
await startCast();
const cards = page.locator('#list .card');
await sleep(400);
await caption('Click the icon', 'Today\'s top 5, already there', `Picked from ${digest.stats.unique} stories across ${nSources} sources. Nothing to configure.`);
await sleep(2600);

await moveTo(cards.nth(0).locator('.headline'), { dx: 0.35 });
await glow(cards.nth(0));
await caption('Every story, explained', 'A summary and why it matters', `Written by Gemini for each of the 5. Click through to the source.`);
await sleep(3000);
await glow(cards.nth(0), false);

if (merged >= 0) {
  const c = cards.nth(merged);
  await c.scrollIntoViewIfNeeded();
  await moveTo(c.locator('.links a').last());
  await glow(c);
  const srcs = c.locator('.src');
  await caption('Deduplicated', 'One story, many sources', `Covered on ${(await srcs.textContent()).replace(' + ', ' and ')}? It becomes one card and ranks higher.`);
  await sleep(2800);
  await glow(c, false);
}

await page.evaluate(() => document.body.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
await sleep(900);
await moveTo(page.locator('#status'), { dx: 0.3 });
await caption('Always fresh', 'New digest at 6 AM and 6 PM IST', 'Built once on the server. The toolbar badge tells you when it lands.');
await sleep(3000);

// Popup: papers
await page.evaluate(() => document.body.scrollTo({ top: 0, behavior: 'smooth' }));
await sleep(700);
await click(page.locator('#tab-papers'));
await caption('Papers tab', 'The research worth reading', 'Top 5 from Hugging Face Daily Papers and arXiv papers trending on Hacker News.');
await sleep(2200);
await page.evaluate(() => document.body.scrollBy({ top: 330, behavior: 'smooth' }));
await sleep(2400);
await page.evaluate(() => { try { localStorage.setItem('aipulse.tab', 'news'); } catch {} });
await fadeOut();

await showCard('arch', 9500);

// Settings: local mode
await go(`chrome-extension://${extId}/src/options/options.html`, { cast: false });
await page.locator('#modeSet:not([hidden])').waitFor();
await dress(1.3, `body.__app { left: 150px; top: 90px; width: 640px; max-height: 900px; margin: 0; padding: 26px 30px 30px; background: #fff; color: #1d1b18; }`);
await startCast();
await sleep(300);
await caption('Prefer no server?', 'Run it in your own browser', 'Switch modes and bring your own Gemini key.');
await sleep(1500);
await click(page.locator('input[name="mode"][value="local"]'));
await moveTo(page.locator('#geminiApiKey'), { dx: 0.3 });
await caption('Prefer no server?', 'Run it in your own browser', 'Chrome asks for site access only if you choose this. Your key goes only to Google.');
await sleep(3200);
await fadeOut();

await showCard('end', 5200);

// ── finish ───────────────────────────────────────────────────────────────────────────────────
clearInterval(ticker);
ff.stdin.end();
await ffDone;
// Thumbnail for YouTube / the store, from the title card.
await page.goto(card('title'));
await sleep(3000);
await page.screenshot({ path: args.out.replace(/\.mp4$/, '') + '-thumbnail.png' });
await ctx.close();
await fs.rm(profile, { recursive: true, force: true });
console.log(`${args.out}  ${(written / FPS).toFixed(1)} s  ${written} frames  digest ${new Date(digest.generatedAt).toISOString()}`);
