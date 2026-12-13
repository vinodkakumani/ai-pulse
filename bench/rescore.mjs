// Re-score a saved run against the current labels.json / tasks without calling any model.
//   node bench/rescore.mjs bench/results/<stamp>.json
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { scoreTask, summarise, toMarkdown } from './score.js';

const file = process.argv[2] ?? (() => { const d = new URL('./results/', import.meta.url); return new URL(readdirSync(d).filter((f) => f.endsWith('.json')).sort().at(-1), d); })();
const run = JSON.parse(readFileSync(file, 'utf8'));
const dir = new URL('./tasks/', import.meta.url);
const tasks = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
const byId = new Map(tasks.map((t) => [t.id, t]));
const labelsPath = new URL('./labels.json', import.meta.url);
const labels = existsSync(labelsPath) ? JSON.parse(readFileSync(labelsPath, 'utf8')) : {};
for (const r of run.runs) {
  r.label = labels[r.task]?.verdict ?? null;
  r.score = scoreTask(r.ok ? r.data : undefined, byId.get(r.task).gold, labels[r.task]);
}
run.summary = run.models.map((m) => summarise(m, run.runs.filter((r) => r.model === m)));
const stamp = String(file).match(/([^/]+)\.json$/)[1];
writeFileSync(file, JSON.stringify(run, null, 2));
writeFileSync(new URL('./RESULTS.md', import.meta.url), toMarkdown({ summary: run.summary, tasks, repeat: run.repeat, today: run.today, stamp, labelled: Object.keys(labels).length }));
console.table(run.summary.map((s) => ({ model: s.model, success: s.successRate, verdict: s.verdictAccuracy, balanced: s.verdictBalanced })));
