// Baseline benchmark: every task in bench/tasks through each model via the same gateway the
// extension uses (streaming, schema validation, one retry with the error). Writes
// bench/results/<stamp>.json and regenerates bench/RESULTS.md.
//
//   GEMINI_API_KEY=… [ANTHROPIC_API_KEY=…] node bench/run.mjs --models gemini-3.8-flash,gemini-3.5-flash-lite [--concurrency 2] [--rpm 10] [--resume bench/results/<stamp>.json]
//
// Infrastructure failures (429 quota, 5xx, timeouts) are retried with backoff and, if they still fail,
// reported as "not completed" and EXCLUDED from quality metrics: they say nothing about the model.
// --resume keeps every completed call from a previous run and only re-runs the ones that failed.
// A per-day quota error stops that model at once (its remaining tasks are recorded as not completed,
// so a later --resume picks them up). Results are saved after every call, so Ctrl-C loses nothing.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { generateStructured } from '../src/core/gateway/index.js';
import { TENDER_SCHEMA, TENDER_SYSTEM, tenderSemantics, buildTenderPrompt, DEFAULT_PROFILE } from '../src/core/tender/index.js';
import { scoreTask, summarise, toMarkdown } from './score.js';
import { releaseToText } from './ocds-text.js';

const argv = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const models = argv('models', 'gemini-3.8-flash,gemini-3.5-flash-lite').split(',');
const concurrency = +argv('concurrency', 2);
const rpm = +argv('rpm', 10); // per model; free-tier Gemini keys are rate-limited per minute
const resumeFrom = argv('resume', null);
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isInfra = (e) => e.name === 'TimeoutError' || e.name === 'AbortError' || e.status === 429 || e.status >= 500;
// Simple per-model pacer: at most `rpm` call starts per minute.
const nextSlot = new Map();
async function pace(model) {
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(model) ?? 0);
  nextSlot.set(model, at + 60_000 / rpm);
  if (at > now) await sleep(at - now);
}

const exhausted = new Set();
async function runOne(model, task) {
  for (let i = 0; ; i++) {
    if (exhausted.has(model)) return notRun(model, task);
    await pace(model);
    const r = await runOnce(model, task);
    if (r.dailyQuota) {
      exhausted.add(model);
      process.stdout.write(`\n  ${model}: daily quota used up; stopping this model (resume later with --resume)\n`);
      return r;
    }
    if (!r.infraError || i === 4) return r;
    const wait = Math.min(120, r.retryAfterS ?? 10 * 2 ** i) * 1000;
    process.stdout.write(`\n  ${model} ${task.id}: ${r.infraError.slice(0, 60)}; retrying in ${Math.round(wait / 1000)}s\n`);
    await sleep(wait);
  }
}

async function runOnce(model, task) {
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
    const msg = String(e.message ?? e).slice(0, 300);
    if (isInfra(e)) return { model, task: task.id, label: labels[task.id]?.verdict ?? null, ok: false, infraError: msg, retryAfterS: e.retryAfterS, dailyQuota: e.dailyQuota || undefined, score: scoreTask(undefined, task.gold, labels[task.id]) };
    return { model, task: task.id, label: labels[task.id]?.verdict ?? null, ok: false, transportError: msg, score: scoreTask(undefined, task.gold, labels[task.id]) };
  }
}
const notRun = (model, task) => ({ model, task: task.id, label: labels[task.id]?.verdict ?? null, ok: false, infraError: 'not run: daily quota used up', score: scoreTask(undefined, task.gold, labels[task.id]) });
const pick = (r) => ({ ok: r.ok, firstTryValid: r.firstTryValid, attempts: r.attempts.length, errors: r.attempts.flatMap((a) => a.errors), ttftMs: r.ttftMs, latencyMs: r.latencyMs, usage: r.usage, costUsd: r.costUsd, data: r.data });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
const outPath = new URL(`./results/${stamp}.json`, import.meta.url);
const save = () => {
  const summary = models.map((m) => summarise(m, runs.filter((r) => r.model === m)));
  writeFileSync(outPath, JSON.stringify({ today, models, tasks: tasks.length, repeat, summary, runs }, null, 2));
  return summary;
};

const prev = resumeFrom ? JSON.parse(readFileSync(resumeFrom, 'utf8')).runs.filter((r) => !r.infraError && !r.transportError) : [];
const runs = [...prev];
for (const model of models) {
  const done = new Set(prev.filter((r) => r.model === model).map((r) => r.task));
  const queue = Array.from({ length: repeat }, () => tasks.filter((t) => repeat > 1 || !done.has(t.id))).flat();
  const total = queue.length;
  if (prev.length) console.log(`${model}: resuming, ${done.size} already completed, ${total} to run`);
  let n = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let t; (t = queue.shift()); ) {
      const r = await runOne(model, t);
      runs.push(r);
      save();
      process.stdout.write(`\r${model}: ${++n}/${total}  `);
    }
  }));
  process.stdout.write('\n');
}

const summary = save();
console.log(`Saved ${outPath.pathname}`);
writeFileSync(new URL('./RESULTS.md', import.meta.url), toMarkdown({ summary, tasks, repeat, today, stamp, labelled: Object.keys(labels).length }));
console.table(summary.map((s) => ({ model: s.model, success: s.successRate, validJson: s.validRate, firstTry: s.firstTryRate, p50ms: s.latencyP50, costPerTask: s.costPerTask })));
