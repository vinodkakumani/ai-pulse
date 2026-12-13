// Scoring for the Tender Scout baseline. Pure functions, unit-tested in tests/bench.test.js.

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 1 && !STOP.has(w)));
const STOP = new Set(['the', 'of', 'and', 'for', 'to', 'in', 'a', 'an', 'ltd', 'limited', 'plc', 'council', 'find', 'tender']);

/** Token overlap relative to the gold string (recall), robust to extra words like "Lot 1 -". */
export function overlap(pred, gold) {
  const g = tokens(gold), p = tokens(pred);
  if (!g.size) return norm(pred) === norm(gold) ? 1 : 0;
  let hit = 0;
  for (const w of g) if (p.has(w)) hit++;
  return hit / g.size;
}

/**
 * Per-field correctness. A field whose gold value is null is skipped (not counted), except the
 * model must not invent one: a non-null prediction against a null gold counts as wrong.
 */
export function scoreTask(data, gold, label) {
  const f = {};
  const d = data;
  f.title = d ? overlap(d.title, gold.title) >= 0.8 : false;
  f.buyer = gold.buyer == null ? null : d ? overlap(d.buyer?.name, gold.buyer) >= 0.7 : false;
  f.deadline = gold.deadline == null ? (d ? d.deadline == null : null) : d ? d.deadline === gold.deadline : false;
  f.amount = gold.amount == null ? null : d ? d.value?.amount != null && Math.abs(d.value.amount - gold.amount) <= Math.max(1, gold.amount * 0.005) : false;
  f.currency = gold.currency == null || gold.amount == null ? null : d ? d.value?.currency === gold.currency : false;
  f.cpv = gold.cpv == null ? null : d ? (d.cpv_codes ?? []).some((c) => c.slice(0, 8) === gold.cpv.slice(0, 8)) : false;
  const verdict = label?.verdict ? (d ? d.fit?.verdict === label.verdict : false) : null;
  const scored = Object.values(f).filter((v) => v !== null);
  const fieldsCorrect = scored.filter(Boolean).length;
  return { fields: f, fieldsCorrect, fieldsScored: scored.length, verdict, success: !!d && fieldsCorrect === scored.length && verdict !== false };
}

const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);
const q = (xs, p) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };

export function summarise(model, all) {
  // Quality metrics use completed calls only; infra failures (quota, 5xx, timeouts) are reported apart.
  const runs = all.filter((r) => !r.infraError);
  const n = runs.length;
  const valid = runs.filter((r) => r.ok).length;
  const firstTry = runs.filter((r) => r.firstTryValid).length;
  const retried = runs.filter((r) => r.attempts > 1).length;
  const fixed = runs.filter((r) => r.attempts > 1 && r.ok).length;
  const fieldHits = runs.reduce((a, r) => a + r.score.fieldsCorrect, 0);
  const fieldTotal = runs.reduce((a, r) => a + r.score.fieldsScored, 0);
  const vr = runs.filter((r) => r.score.verdict !== null);
  // Balanced accuracy = mean per-class recall. With a skip-heavy set, plain accuracy rewards a model
  // that always says "skip"; balanced accuracy gives that model 33%.
  const classes = [...new Set(vr.map((r) => r.label))];
  const balanced = classes.length ? classes.reduce((a, c) => { const xs = vr.filter((r) => r.label === c); return a + xs.filter((r) => r.score.verdict).length / xs.length; }, 0) / classes.length : null;
  const cost = runs.reduce((a, r) => a + (r.costUsd ?? 0), 0);
  const perField = {};
  for (const k of ['title', 'buyer', 'deadline', 'amount', 'currency', 'cpv']) {
    const xs = runs.map((r) => r.score.fields[k]).filter((v) => v !== null);
    perField[k] = pct(xs.filter(Boolean).length, xs.length);
  }
  return {
    model, n, attempted: all.length, notCompleted: all.length - n,
    successRate: pct(runs.filter((r) => r.score.success).length, n),
    validRate: pct(valid, n), firstTryRate: pct(firstTry, n), retried, fixedByRetry: fixed,
    transportErrors: runs.filter((r) => r.transportError).length,
    fieldAccuracy: pct(fieldHits, fieldTotal), perField,
    verdictAccuracy: pct(vr.filter((r) => r.score.verdict).length, vr.length), verdictBalanced: balanced == null ? null : Math.round(balanced * 1000) / 10, verdictN: vr.length,
    ttftP50: q(runs.map((r) => r.ttftMs), 0.5), latencyP50: q(runs.map((r) => r.latencyMs), 0.5), latencyP95: q(runs.map((r) => r.latencyMs), 0.95),
    tokensIn: Math.round(runs.reduce((a, r) => a + (r.usage?.input ?? 0), 0) / n), tokensOut: Math.round(runs.reduce((a, r) => a + (r.usage?.output ?? 0), 0) / n),
    costPerTask: n ? +(cost / n).toFixed(6) : null, costPer1k: n ? +((cost / n) * 1000).toFixed(2) : null,
  };
}

export function toMarkdown({ summary, tasks, repeat, today, stamp, labelled }) {
  const it = tasks.filter((t) => t.group === 'it').length;
  const fmt = (v, suf = '') => (v == null ? '—' : `${v}${suf}`);
  const rows = summary.map((s) => `| \`${s.model}\` | ${s.n}/${s.attempted} | ${fmt(s.successRate, '%')} | ${fmt(s.validRate, '%')} | ${fmt(s.firstTryRate, '%')} | ${s.fixedByRetry}/${s.retried} | ${fmt(s.fieldAccuracy, '%')} | ${fmt(s.verdictAccuracy, '%')} (${fmt(s.verdictBalanced, '%')}) | ${fmt(s.ttftP50, ' ms')} | ${fmt(s.latencyP50, ' ms')} / ${fmt(s.latencyP95, ' ms')} | $${s.costPerTask?.toFixed(5)} ($${s.costPer1k} / 1k) |`);
  const fieldRows = summary.map((s) => `| \`${s.model}\` | ${Object.values(s.perField).map((v) => fmt(v, '%')).join(' | ')} |`);
  return `# Tender Scout baseline results

Run ${stamp} UTC · ${tasks.length} live Find a Tender notices (${it} IT, ${tasks.length - it} other sectors)${repeat > 1 ? ` × ${repeat} repeats` : ''} · ${labelled} hand-labelled bid/consider/skip verdicts · "today" = ${today}.
Every call goes through the same gateway as the extension: streamed, validated against \`TENDER_SCHEMA\` plus cross-field rules, and retried once with the validation errors if it fails.

| Model | Completed | Success | Valid JSON (final) | Valid JSON (1st try) | Fixed by retry | Field accuracy | Verdict accuracy (balanced) | TTFT p50 | Latency p50 / p95 | Cost per task |
|---|---|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}

**Field accuracy by field**

| Model | Title | Buyer | Deadline | Value | Currency | CPV |
|---|---|---|---|---|---|---|
${fieldRows.join('\n')}

**Definitions**
- **Completed**: calls that got an answer. Quota (429), server (5xx) and timeout failures are retried with backoff; any that still fail are excluded from every other column, because they say nothing about the model.
- **Success**: the final reply is valid AND every gold field present in the notice's OCDS data is extracted correctly AND (where labelled) the verdict matches the hand label.
- **Valid JSON**: parses and passes the JSON Schema and cross-field rules (final = after the one allowed retry).
- **Verdict accuracy**: share of hand labels matched; in brackets, balanced accuracy (mean recall over bid / consider / skip), which is the fairer number because most notices are skips.
- **Field accuracy**: title (≥80% token recall), buyer (≥70%), deadline (exact date), value (±0.5%), currency (exact), main CPV (listed). Gold = the buyer's own OCDS release, not model output.
- **Latency**: wall clock for the whole call including any retry; TTFT = first streamed token. **Cost** = list price × billed tokens (thinking included), see \`src/core/gateway/pricing.js\`.

Reproduce: \`node bench/collect.mjs\` (on a machine that can reach find-tender.service.gov.uk), label \`bench/labels.json\`, then \`GEMINI_API_KEY=… node bench/run.mjs --models ${summary.map((s) => s.model).join(',')}\`. Raw per-task output: \`bench/results/${stamp}.json\`.
`;
}
