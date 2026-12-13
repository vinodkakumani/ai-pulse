// Baseline benchmark: every task in bench/tasks through each model via the same gateway the
// extension uses (streaming, schema validation, one retry with the error). Writes
// bench/results/<stamp>.json and regenerates bench/RESULTS.md.
//
//   GEMINI_API_KEY=… [ANTHROPIC_API_KEY=…] node bench/run.mjs --models gemini-3.8-flash,gemini-3.5-flash-lite [--concurrency 3] [--repeat 1]
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { generateStructured } from '../src/core/gateway/index.js';
import { TENDER_SCHEMA, TENDER_SYSTEM, tenderSemantics, buildTenderPrompt, DEFAULT_PROFILE } from '../src/core/tender/index.js';
import { scoreTask, summarise, toMarkdown } from './score.js';
import { releaseToText } from './ocds-text.js';

const argv = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const models = argv('models', 'gemini-3.8-flash,gemini-3.5-flash-lite').split(',');
const concurrency = +argv('concurrency', 3);
const repeat = +argv('repeat', 1);
const dir = new URL('./tasks/', import.meta.url);
const tasks = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
// Each task is judged as of its own date (asOf, else collectedAt), so deadline rules mean the same on every rerun.
const todayOverride = argv('today', null);
const asOf = (t) => todayOverride ?? t.asOf ?? t.collectedAt ?? new Date().toISOString().slice(0, 10);
const today = todayOverride ?? 'per task (asOf)';
const labelsPath = new URL('./labels.json', import.meta.url);
const labels = existsSync(labelsPath) ? JSON.parse(readFileSync(labelsPath, 'utf8')) : {};
const keyFor = (m) => (m.startsWith('claude-') ? process.env.ANTHROPIC_API_KEY : process.env.GEMINI_API_KEY);
for (const m of models) if (!keyFor(m)) throw new Error(`Missing API key env var for ${m}`);
if (!tasks.length) throw new Error('No tasks in bench/tasks. Run bench/collect.mjs first.');

async function runOne(model, task) {
  const today = asOf(task);
  try {
    const r = await generateStructured({
      fetch, model, apiKey: keyFor(model), system: TENDER_SYSTEM,
      // Re-render from the stored release so renderer fixes apply without re-collecting.
      prompt: buildTenderPrompt({ ...task, text: task.release ? releaseToText(task.release) : task.text, profile: DEFAULT_PROFILE, today }),
      schema: TENDER_SCHEMA, semantic: (d) => tenderSemantics(d, { today }),
      signal: AbortSignal.timeout(90_000),
    });
    return { model, task: task.id, label: labels[task.id]?.verdict ?? null, ...pick(r), score: scoreTask(r.ok ? r.data : undefined, task.gold, labels[task.id]) };
  } catch (e) {
    return { model, task: task.id, label: labels[task.id]?.verdict ?? null, ok: false, transportError: String(e.message ?? e).slice(0, 300), score: scoreTask(undefined, task.gold, labels[task.id]) };
  }
}
const pick = (r) => ({ ok: r.ok, firstTryValid: r.firstTryValid, attempts: r.attempts.length, errors: r.attempts.flatMap((a) => a.errors), ttftMs: r.ttftMs, latencyMs: r.latencyMs, usage: r.usage, costUsd: r.costUsd, data: r.data });

const runs = [];
for (const model of models) {
  const queue = Array.from({ length: repeat }, () => tasks).flat();
  let done = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let t; (t = queue.shift()); ) {
      const r = await runOne(model, t);
      runs.push(r);
      process.stdout.write(`\r${model}: ${++done}/${tasks.length * repeat}  `);
    }
  }));
  process.stdout.write('\n');
}

const summary = models.map((m) => summarise(m, runs.filter((r) => r.model === m)));
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(new URL(`./results/${stamp}.json`, import.meta.url), JSON.stringify({ today, models, tasks: tasks.length, repeat, summary, runs }, null, 2));
writeFileSync(new URL('./RESULTS.md', import.meta.url), toMarkdown({ summary, tasks, repeat, today, stamp, labelled: Object.keys(labels).length }));
console.table(summary.map((s) => ({ model: s.model, success: s.successRate, validJson: s.validRate, firstTry: s.firstTryRate, p50ms: s.latencyP50, costPerTask: s.costPerTask })));
