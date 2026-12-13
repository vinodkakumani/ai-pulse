// Records the Tender Scout demo video: the real unpacked extension in headless Chromium, its side
// panel docked beside a real UK tender notice, with title / how-it-works / results / end cards.
// Output: 1920×1080, 30 fps, H.264 MP4 (+ voiceover with --voice).
//
//   node scripts/demo-video/record-scout.mjs --lines /tmp/scout-lines.json      # narration script only
//   .venv/bin/python scripts/demo-video/narrate.py /tmp/scout-lines.json /tmp/scout-voice …
//   node scripts/demo-video/record-scout.mjs --voice /tmp/scout-voice --results bench/results/<stamp>.json
//
// Nothing about the extension is mocked. The model replies are real Gemini streams captured with
// capture-streams.mjs (streams/<task>.json) and replayed byte for byte, with their original timing,
// from a local HTTPS server that Chromium resolves generativelanguage.googleapis.com to. So the
// panel streams, validates and retries exactly as it does live, and no API key is needed here.

import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { noticePage } from './scout-notice.js';
import { check } from '../../src/core/gateway/index.js';
import { TENDER_SCHEMA, tenderSemantics } from '../../src/core/tender/index.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  ({ chromium } = createRequire(path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'x'))('playwright'));
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const W = 1920, H = 1080, FPS = 30;

const { values: args } = parseArgs({ options: {
  out: { type: 'string', default: path.join(ROOT, 'video', 'tender-scout-demo.mp4') },
  streams: { type: 'string', default: path.join(HERE, 'streams') },
  live: { type: 'string', default: '105838-2026' }, // clean first-try reply
  retry: { type: 'string', default: '103079-2026' }, // reply that failed validation and was retried
  results: { type: 'string' }, // bench/results/<stamp>.json for the results card
  lines: { type: 'string' },
  voice: { type: 'string' },
} });

// ── data ─────────────────────────────────────────────────────────────────────────────────────
const readJson = async (p) => JSON.parse(await fs.readFile(p, 'utf8'));
const task = (id) => readJson(path.join(ROOT, 'bench/tasks', `${id}.json`));
const streams = { live: await readJson(path.join(args.streams, `${args.live}.json`)), retry: await readJson(path.join(args.streams, `${args.retry}.json`)) };
const tasks = { live: await task(args.live), retry: await task(args.retry) };
const pages = { live: noticePage(tasks.live), retry: noticePage(tasks.retry) };
const results = args.results ? await readJson(args.results) : null;
const manifest = await readJson(path.join(ROOT, 'extensions/tender-scout/manifest.json'));

// What each reply says, re-derived from the recorded bytes with the extension's own validator.
function replyText(attempt) {
  let text = '';
  for (const m of attempt.chunks.map((c) => c.text).join('').matchAll(/^data: (.*)$/gm)) {
    try { for (const p of JSON.parse(m[1]).candidates?.[0]?.content?.parts ?? []) if (!p.thought && p.text) text += p.text; } catch {}
  }
  return text;
}
const judge = (s, a) => check(replyText(a), TENDER_SCHEMA, (d) => tenderSemantics(d, { today: s.today }));
const liveFinal = judge(streams.live, streams.live.attempts.at(-1)).data?.fit ?? {};
const retryFirst = judge(streams.retry, streams.retry.attempts[0]);
if (!retryFirst.errors.length) throw new Error(`${args.retry}: first attempt is valid; pick a stream that was retried`);
const retryFinal = judge(streams.retry, streams.retry.attempts.at(-1));
const modelName = (id) => ({ 'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite', 'gemini-3.8-flash': 'Gemini 3.8 Flash', 'claude-haiku-5-5': 'Claude Haiku 5.5' })[id] ?? id;
const sec = (ms) => (ms / 1000).toFixed(1).replace(/\.0$/, '');
const say = (n) => String(n);
// Validator messages in plain words, e.g. "$.title: longer than 200 chars (247)".
function ruleSay(e) {
  const m = /^\$\.([\w.[\]]+): longer than (\d+) chars \((\d+)\)/.exec(e);
  if (m) return `the ${m[1].replace(/^fit\./, '')} was ${m[3]} characters, over the schema's ${m[2]}-character limit`;
  return e.replace(/^\$\.?[\w.[\]]*:\s*/, '').replace(/\s*\(.*\)$/, '');
}
const wireNote = (e) => (/longer than|shorter than|at most|at least|pattern/.test(e) ? ' Length limits are checked by Tender Scout itself, not by the API.' : '');

// Narration, one line per segment; numbers come from the recorded replies and the results file.
const best = results?.summary ? [...results.summary].sort((a, b) => (b.verdictBalanced ?? 0) - (a.verdictBalanced ?? 0)) : [];
const LINES = {
  title: 'Public bodies in the UK publish thousands of tenders every month. Reading each one to decide whether to bid takes hours. Tender Scout makes that call in seconds, right in Chrome.',
  how: 'It reads the notice you have open, and sends it to Gemini with your company profile and a JSON schema. The reply streams back, is checked against the schema and a set of business rules, and if anything fails, it goes back to the model once, with the exact errors.',
  live: `Here is a real notice from Find a Tender. I open Tender Scout and click Analyse. The answer streams in, field by field.`,
  verdict: `${liveFinal.verdict === 'bid' ? 'Bid' : liveFinal.verdict === 'skip' ? 'Skip' : 'Consider'}, with a score of ${say(liveFinal.score)} and ${liveFinal.confidence} confidence. The value isn't published and the requirements are in the tender documents, so it won't claim high confidence. The reply passed every check on the first try, in ${sec(streams.live.latencyMs ?? 1600)} seconds, for a fraction of a cent.`,
  retry: `Models don't always get it right. On this notice, the first reply broke the schema: ${ruleSay(retryFirst.errors[0])}.${wireNote(retryFirst.errors[0])} It sent the error back once, and the second reply passed.`,
  log: 'The validation log shows both attempts, and the raw JSON is one click away.',
  ...(results && { results: `On ${results.tasks} real tenders, ${best.map((s) => `${modelName(s.model)} returned valid JSON ${s.validRate} percent of the time`).join(', and ')}. ${best[0] ? `${modelName(best[0].model)} picked the right verdict most often, at ${best[0].verdictBalanced} percent balanced accuracy.` : ''}` }),
  settings: 'You bring your own key. It stays in your browser, and goes only to the model provider you pick: Gemini Flash, Flash-Lite, or Claude Haiku. Your company profile decides what counts as a good fit.',
  end: 'Tender Scout. Open source, on GitHub.',
};
if (args.lines) {
  await fs.writeFile(args.lines, JSON.stringify(LINES, null, 2));
  console.log(Object.entries(LINES).map(([k, v]) => `${k.padEnd(8)} ${v}`).join('\n'));
  process.exit(0);
}
const voiceMs = args.voice ? await readJson(path.join(args.voice, 'durations.json')) : {};
for (const id of Object.keys(LINES)) if (args.voice && !voiceMs[id]) throw new Error(`no voice clip for "${id}"; re-run narrate.py`);

// ── replay server: notice pages + Gemini streams, over HTTPS on localhost ─────────────────────
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ts-demo-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=notice.example',
  '-addext', 'subjectAltName=DNS:notice.example,DNS:generativelanguage.googleapis.com',
  '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
let current = { stream: streams.live, n: 0 };
const timers = new Set();
const server = https.createServer({ key: await fs.readFile(path.join(tmp, 'key.pem')), cert: await fs.readFile(path.join(tmp, 'cert.pem')) }, (req, res) => {
  const host = (req.headers.host ?? '').split(':')[0];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  if (host === 'notice.example') {
    const p = Object.values(pages).find((x) => new URL(x.url).pathname === req.url.split('?')[0]);
    return p ? res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(p.html) : res.writeHead(404).end();
  }
  if (host === 'generativelanguage.googleapis.com' && /:streamGenerateContent/.test(req.url)) {
    req.resume();
    const a = current.stream.attempts[Math.min(current.n++, current.stream.attempts.length - 1)];
    res.writeHead(a.status, { 'content-type': 'text/event-stream', ...cors });
    const end = Math.max(...a.chunks.map((c) => c.t));
    for (const c of a.chunks) {
      const id = setTimeout(() => { timers.delete(id); res.write(c.text); if (c.t === end) res.end(); }, c.t);
      timers.add(id);
    }
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

// ── extension: built, then a demo copy whose panel may be docked inside the notice page ───────
execFileSync('bash', ['scripts/build-scout.sh'], { cwd: ROOT, stdio: 'ignore' });
const EXT = path.join(tmp, 'ext');
await fs.cp(path.join(ROOT, 'extensions/tender-scout'), EXT, { recursive: true });
const m2 = await readJson(path.join(EXT, 'manifest.json'));
m2.host_permissions.push('https://notice.example/*');
m2.web_accessible_resources = [{ resources: ['*'], matches: ['https://notice.example/*'] }];
await fs.writeFile(path.join(EXT, 'manifest.json'), JSON.stringify(m2));

const ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
  channel: 'chromium', headless: true, viewport: { width: W, height: H }, deviceScaleFactor: 1, ignoreHTTPSErrors: true,
  colorScheme: 'light', locale: 'en-GB', timezoneId: 'Europe/London',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--hide-scrollbars', '--font-render-hinting=none',
    '--no-proxy-server', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP notice.example 127.0.0.1:${port}, MAP generativelanguage.googleapis.com 127.0.0.1:${port}`],
});
const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
// A placeholder key: requests never leave this machine.
await sw.evaluate((model) => chrome.storage.local.set({ settings: { geminiApiKey: 'demo-replay-no-real-key', model } }), streams.live.model);
const page = ctx.pages()[0] ?? await ctx.newPage();
const cdp = await ctx.newCDPSession(page);

// ── capture: CDP screencast → constant 30 fps stream into ffmpeg ─────────────────────────────
await fs.mkdir(path.dirname(args.out), { recursive: true });
const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS),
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

const cues = [];
let segAt = 0, segId = null;
function seg(id) { segId = id; segAt = performance.now(); cues.push({ id, t: (segAt - t0) / 1000 }); }
async function hold(ms, breath = 450) {
  const need = Math.max(ms, (voiceMs[segId] ?? 0) + breath);
  const left = need - (performance.now() - segAt);
  if (left > 0) await sleep(left);
}

// ── staging: the notice as a browser window, the side panel docked on its right ──────────────
const PANEL = { x: 790, y: 48, w: 440, h: 790, zoom: 1.24 }; // css px inside the panel; ×zoom on screen
const STAGE_CSS = `
  html { background: radial-gradient(1200px 800px at 18% 12%, #16204a 0%, transparent 60%), radial-gradient(900px 700px at 90% 100%, #0f1a2e 0%, transparent 60%), #0c0e13 !important; width: ${W}px; height: ${H}px; overflow: hidden; }
  body.__win { position: absolute; left: ${48 / 0.92}px; top: ${PANEL.y / 0.92}px; width: ${742 / 0.92}px; height: ${(PANEL.h * PANEL.zoom) / 0.92}px; margin: 0; overflow: auto; border-radius: 14px 0 0 14px; box-shadow: 0 30px 80px rgba(0,0,0,.55); zoom: .92; }
  body.__win::-webkit-scrollbar { display: none; }
  #__panel { position: fixed; left: ${PANEL.x}px; top: ${PANEL.y}px; width: ${PANEL.w}px; height: ${PANEL.h}px; border: 0; transform: scale(${PANEL.zoom}); transform-origin: 0 0; border-radius: 0 12px 12px 0; box-shadow: 0 30px 80px rgba(0,0,0,.55), -1px 0 0 #d7dbe2; background: #f7f8fa; z-index: 98; }
  .__cap { position: fixed; left: ${PANEL.x + PANEL.w * PANEL.zoom + 64}px; top: 0; height: ${H}px; width: ${W - (PANEL.x + PANEL.w * PANEL.zoom + 64) - 56}px; display: flex; flex-direction: column; justify-content: center; font-family: Inter, system-ui, sans-serif; color: #eef1f6; -webkit-font-smoothing: antialiased; z-index: 99; }
  .__cap .__e { font-size: 20px; font-weight: 650; letter-spacing: .14em; text-transform: uppercase; color: #5c7cfa; margin: 0 0 18px; }
  .__cap .__t { font-size: 50px; line-height: 1.08; letter-spacing: -.03em; font-weight: 740; margin: 0; }
  .__cap .__s { font-size: 26px; line-height: 1.45; color: #a3abb8; margin: 22px 0 0; }
  .__cap > div { transition: opacity .45s ease, transform .45s ease; }
  .__cap > div.out { opacity: 0; transform: translateY(14px); }
  .__note { position: fixed; left: 48px; bottom: 22px; font: 500 17px Inter, system-ui, sans-serif; color: #7d8696; z-index: 99; }
  .__cursor { position: fixed; left: 0; top: 0; z-index: 100; pointer-events: none; transition: transform .75s cubic-bezier(.45,.05,.2,1); filter: drop-shadow(0 2px 3px rgba(0,0,0,.45)); }
  .__cursor .r { position: absolute; left: -16px; top: -16px; width: 32px; height: 32px; border-radius: 50%; border: 3px solid #5c7cfa; opacity: 0; }
  .__cursor .r.go { animation: __ring .5s ease-out; }
  @keyframes __ring { from { opacity: 1; transform: scale(.4); } to { opacity: 0; transform: scale(1.6); } }
  .__fade { position: fixed; inset: 0; background: #0c0e13; z-index: 101; pointer-events: none; transition: opacity .5s ease; }
`;
const GLOW_CSS = '.__glow { outline: 3px solid #5c7cfa !important; outline-offset: 3px; border-radius: 10px; transition: outline-color .3s; }';
const CURSOR_SVG = '<svg width="30" height="38" viewBox="0 0 30 38"><path d="M2 2 L2 30 L9.5 23 L14.5 35 L19.5 33 L14.5 21.5 L25 21.5 Z" fill="#fff" stroke="#111" stroke-width="2" stroke-linejoin="round"/></svg>';
let cursor = { x: W / 2, y: H + 40 };

async function stageNotice(p, note) {
  await stopCast();
  await page.goto(p.url, { waitUntil: 'load' });
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]?.id, p.url);
  await page.addStyleTag({ content: STAGE_CSS });
  await page.evaluate(({ svg, cursor, src, note }) => {
    document.body.classList.add('__win');
    const html = document.documentElement;
    const panel = Object.assign(document.createElement('iframe'), { id: '__panel', src });
    const cap = Object.assign(document.createElement('div'), { className: '__cap' });
    cap.innerHTML = '<div class="out"><p class="__e"></p><p class="__t"></p><p class="__s"></p></div>';
    const cur = Object.assign(document.createElement('div'), { className: '__cursor' });
    cur.innerHTML = svg + '<div class="r"></div>';
    cur.style.transition = 'none';
    cur.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
    const n = Object.assign(document.createElement('div'), { className: '__note', textContent: note });
    const fade = Object.assign(document.createElement('div'), { className: '__fade' });
    html.append(panel, cap, n, cur, fade);
  }, { svg: CURSOR_SVG, cursor, src: `chrome-extension://${extId}/sidepanel.html?tab=${tabId}`, note });
  const frame = page.frameLocator('#__panel');
  await frame.locator('#model option').first().waitFor({ state: 'attached' });
  await page.frame({ url: /sidepanel\.html/ }).addStyleTag({ content: GLOW_CSS });
  await page.evaluate(() => document.fonts.ready);
  await startCast();
  await page.evaluate(() => requestAnimationFrame(() => { document.querySelector('.__cursor').style.transition = ''; document.querySelector('.__fade').style.opacity = '0'; }));
  await sleep(500);
  return frame;
}

async function caption(e, t, s) {
  await page.evaluate(() => document.querySelector('.__cap > div').classList.add('out'));
  await sleep(450);
  await page.evaluate(([e, t, s]) => {
    const d = document.querySelector('.__cap > div');
    d.querySelector('.__e').textContent = e; d.querySelector('.__t').textContent = t; d.querySelector('.__s').textContent = s;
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
  await page.mouse.move(x, y, { steps: 12 });
  await sleep(800);
}
async function click(locator) {
  await moveTo(locator);
  await page.evaluate(() => { const r = document.querySelector('.__cursor .r'); r.classList.remove('go'); void r.offsetWidth; r.classList.add('go'); });
  // Inside the scaled panel iframe Playwright's hit test misses, so click via the DOM (same handler).
  await locator.evaluate((el) => el.click());
  await sleep(350);
}
const glow = (locator, on = true) => locator.evaluate((el, on) => el.classList.toggle('__glow', on), on);
const panelScroll = (frame, sel, block = 'start') => frame.locator(sel).evaluate((el, block) => el.scrollIntoView({ behavior: 'smooth', block }), block);
async function fadeOut() {
  await page.evaluate(() => { const f = document.createElement('div'); f.style.cssText = 'position:fixed;inset:0;background:#0c0e13;z-index:101;transition:opacity .5s;opacity:0'; document.documentElement.appendChild(f); requestAnimationFrame(() => (f.style.opacity = '1')); });
  await sleep(600);
}
const cardData = (extra = {}) => ({ version: manifest.version, ...extra });
const card = (scene, data = cardData()) => `${pathToFileURL(path.join(HERE, 'scout-stage.html'))}?scene=${scene}&data=${encodeURIComponent(JSON.stringify(data))}`;
async function go(url) {
  await stopCast();
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await startCast();
}
async function waitDone(frame) {
  await frame.locator('.badge.ok, .badge.fixed, .badge.bad').waitFor({ timeout: 60_000 });
}

// ── the film ─────────────────────────────────────────────────────────────────────────────────
const REPLAY_NOTE = `Model replies: real ${modelName(streams.live.model)} streams, recorded ${streams.live.capturedAt?.slice(0, 10) ?? ''} and replayed with their original timing.`;
await go(card('title'));
startClock();
seg('title');
await hold(5500, 600);
await fadeOut();

await go(card('how'));
seg('how');
await hold(12000);
await fadeOut();

// A clean first-try reply, streamed live.
current = { stream: streams.live, n: 0 };
let frame = await stageNotice(pages.live, REPLAY_NOTE);
seg('live');
await caption('Find a Tender', 'Open a notice. Click Analyse.', `${tasks.live.gold.buyer}. Real notice ${args.live}.`);
await sleep(900);
await click(frame.locator('#analyse'));
await caption('Streaming', 'Fields fill in as the JSON arrives', `${modelName(streams.live.model)}, structured output with a JSON Schema.`);
await sleep(Math.min(700, streams.live.ttftMs ?? 700));
await panelScroll(frame, '#verdict');
await waitDone(frame);
await hold(3000);

seg('verdict');
await moveTo(frame.locator('#verdict'), { dx: 0.3 });
await glow(frame.locator('#verdict'));
await caption('The verdict', `${liveFinal.verdict?.[0].toUpperCase()}${liveFinal.verdict?.slice(1)} · ${liveFinal.score} · ${liveFinal.confidence} confidence`, 'No published value, requirements in the documents: so not high confidence. Those lower the score and confidence, not the verdict.');
await sleep(2600);
await glow(frame.locator('#verdict'), false);
await moveTo(frame.locator('#status'), { dx: 0.4 });
await glow(frame.locator('#status'));
await caption('Validated', 'Valid JSON, first try', `Time to first token ${streams.live.ttftMs ?? '–'} ms · total ${sec(streams.live.latencyMs ?? 0)} s · $${(streams.live.costUsd ?? 0).toFixed(4)}`);
await hold(4000);
await glow(frame.locator('#status'), false);
await fadeOut();

// A reply that broke a rule, caught and fixed by the one retry.
current = { stream: streams.retry, n: 0 };
frame = await stageNotice(pages.retry, REPLAY_NOTE);
seg('retry');
await caption('When the model slips', 'Caught, corrected, once', `${tasks.retry.gold.buyer}. Real notice ${args.retry}.`);
await sleep(600);
await click(frame.locator('#analyse'));
await frame.locator('#badge:text-matches("retrying")').waitFor({ timeout: 60_000 });
await moveTo(frame.locator('#status'), { dx: 0.4 });
await glow(frame.locator('#status'));
await caption('Attempt 1 failed', 'Sent back with the error', retryFirst.errors[0]);
await waitDone(frame);
await caption('Attempt 2', 'Valid · fixed on retry', `${retryFinal.errors.length ? 'Still invalid' : 'Passed schema and business rules'}.`);
await hold(3500);
await glow(frame.locator('#status'), false);

seg('log');
await panelScroll(frame, '#raw-wrap', 'start');
await sleep(800);
await click(frame.locator('#raw-wrap > summary'));
await panelScroll(frame, '#raw-wrap', 'start');
await glow(frame.locator('#log'));
await caption('Validation log', 'Every attempt, every error', 'Then the raw JSON, ready to copy.');
await sleep(2600);
await glow(frame.locator('#log'), false);
await frame.locator('#raw').evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
await hold(2500);
await fadeOut();

if (results) {
  await go(card('results', cardData({ tasks: results.tasks, summary: results.summary })));
  seg('results');
  await hold(11000);
  await fadeOut();
}

// Settings: bring your own key.
await stopCast();
await page.goto(`chrome-extension://${extId}/options.html`, { waitUntil: 'load' });
await page.locator('#profile').waitFor();
await page.addStyleTag({ content: STAGE_CSS.replace('body.__win', 'body.__x') + `body.__opt { position: absolute; left: 90px; top: 50px; width: 640px; max-height: 700px; margin: 0; padding: 28px 34px 34px; background: #fff; color: #14171c; border-radius: 14px; overflow: hidden; zoom: 1.4; box-shadow: 0 30px 80px rgba(0,0,0,.55); } body.__opt textarea { min-height: 150px; }` });
await page.evaluate(({ svg, cursor }) => {
  document.body.classList.add('__opt');
  const html = document.documentElement;
  const cap = Object.assign(document.createElement('div'), { className: '__cap' });
  cap.style.left = '1110px'; cap.style.width = '740px';
  cap.innerHTML = '<div class="out"><p class="__e"></p><p class="__t"></p><p class="__s"></p></div>';
  const cur = Object.assign(document.createElement('div'), { className: '__cursor' });
  cur.innerHTML = svg + '<div class="r"></div>';
  cur.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
  html.append(cap, cur);
}, { svg: CURSOR_SVG, cursor });
await startCast();
seg('settings');
await caption('Settings', 'Bring your own key', 'Stored in this browser only. Sent only to the provider you pick.');
await sleep(1000);
await moveTo(page.locator('#gemini'), { dx: 0.3 });
await sleep(1200);
await moveTo(page.locator('#model'), { dx: 0.3 });
await caption('Settings', 'Your profile, your fit', 'Gemini 3.8 Flash, 3.5 Flash-Lite or Claude Haiku 5.5. The profile decides what a good fit is.');
await sleep(1200);
await moveTo(page.locator('#profile'), { dx: 0.4, dy: 0.3 });
await hold(5000);
await fadeOut();

await go(card('end'));
seg('end');
await hold(4200, 1400);
await fadeOut();

// ── finish ───────────────────────────────────────────────────────────────────────────────────
clearInterval(ticker);
ff.stdin.end();
await ffDone;
await page.goto(card('title'));
await sleep(3000);
await page.screenshot({ path: args.out.replace(/\.mp4$/, '') + '-thumbnail.png' });
await ctx.close();
for (const id of timers) clearTimeout(id);
server.close();
await fs.rm(tmp, { recursive: true, force: true });

if (args.voice) {
  const silent = args.out.replace(/\.mp4$/, '.silent.mp4');
  await fs.rename(args.out, silent);
  const ins = cues.flatMap((c) => ['-i', path.join(args.voice, `${c.id}.wav`)]);
  const delays = cues.map((c, i) => `[${i + 1}:a]adelay=${Math.round(c.t * 1000)}:all=1[a${i}]`).join(';');
  const mix = `${delays};${cues.map((_, i) => `[a${i}]`).join('')}amix=inputs=${cues.length}:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,apad[a]`;
  await new Promise((res, rej) => spawn('ffmpeg', ['-y', '-loglevel', 'error', '-i', silent, ...ins, '-filter_complex', mix,
    '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', args.out],
  { stdio: 'inherit' }).on('close', (c) => (c ? rej(new Error(`ffmpeg mux exited ${c}`)) : res())));
  await fs.rm(silent);
}
console.log(`${args.out}  ${(written / FPS).toFixed(1)} s  ${written} frames`);
console.log(cues.map((c) => `${c.t.toFixed(1).padStart(5)}s  ${c.id}`).join('\n'));
