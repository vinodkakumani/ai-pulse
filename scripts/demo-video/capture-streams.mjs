// Records real Gemini streams for the Tender Scout demo video, so the video shows genuine model
// output and genuine timing without the recorder needing an API key.
//
//   set -a; . path/to/.env; set +a      # GEMINI_API_KEY, never printed
//   node scripts/demo-video/capture-streams.mjs --model gemini-3.5-flash-lite --tasks 105838-2026,103079-2026
//
// For each task it sends exactly what the extension would send for the demo notice page
// (scripts/demo-video/scout-stage.mjs renders the same text), through the same gateway, and saves
// every response body chunk with its arrival time to scripts/demo-video/streams/<task>.json.
// Only response bodies are stored: no request headers, so the key never touches disk.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generateStructured } from '../../src/core/gateway/index.js';
import { TENDER_SCHEMA, TENDER_SYSTEM, tenderSemantics, buildTenderPrompt, DEFAULT_PROFILE } from '../../src/core/tender/index.js';
import { noticePage } from './scout-notice.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const { values: args } = parseArgs({ options: {
  model: { type: 'string', default: 'gemini-3.5-flash-lite' },
  tasks: { type: 'string', default: '105838-2026,103079-2026' },
  today: { type: 'string', default: new Date().toISOString().slice(0, 10) },
} });
const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error('GEMINI_API_KEY is not set');

await fs.mkdir(path.join(HERE, 'streams'), { recursive: true });
for (const id of args.tasks.split(',')) {
  const task = JSON.parse(await fs.readFile(path.join(ROOT, 'bench/tasks', `${id}.json`), 'utf8'));
  const page = noticePage(task);
  const attempts = [];
  // Tee every response: pass the bytes through to the gateway untouched and note when each arrived.
  const teeFetch = async (url, init) => {
    const t0 = performance.now();
    const res = await fetch(url, init);
    const rec = { status: res.status, chunks: [] };
    attempts.push(rec);
    const dec = new TextDecoder();
    const body = new ReadableStream({
      async start(ctrl) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          rec.chunks.push({ t: Math.round(performance.now() - t0), text: dec.decode(value, { stream: true }) });
          ctrl.enqueue(value);
        }
        ctrl.close();
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  const r = await generateStructured({
    fetch: teeFetch, model: args.model, apiKey, system: TENDER_SYSTEM,
    prompt: buildTenderPrompt({ url: page.url, title: page.title, text: page.text, profile: DEFAULT_PROFILE, today: args.today }),
    schema: TENDER_SCHEMA, semantic: (d) => tenderSemantics(d, { today: args.today }),
  });
  const out = { task: id, model: args.model, today: args.today, capturedAt: new Date().toISOString(), ok: r.ok, retried: r.retried, ttftMs: r.ttftMs, latencyMs: r.latencyMs, usage: r.usage, costUsd: r.costUsd, verdict: r.data?.fit, attempts };
  await fs.writeFile(path.join(HERE, 'streams', `${id}.json`), JSON.stringify(out, null, 2));
  console.log(`${id}: ok=${r.ok} retried=${r.retried} verdict=${r.data?.fit?.verdict} ${r.data?.fit?.score} ttft=${r.ttftMs}ms total=${r.latencyMs}ms chunks=${attempts.map((a) => a.chunks.length).join('+')}`);
}
