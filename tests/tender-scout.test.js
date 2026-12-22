// Week 2: Tender Scout. Streaming + JSON Schema + validation + one retry, tested on REAL Gemini
// replies (recorded byte for byte by scripts/demo-video/capture-streams.mjs) and on every
// business rule the validator enforces.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateStructured, validate, wireSchema, check, costUsd } from '../src/core/gateway/index.js';
import { TENDER_SCHEMA, TENDER_SYSTEM, tenderSemantics, buildTenderPrompt, DEFAULT_PROFILE } from '../src/core/tender/index.js';
import { noticePage } from '../scripts/demo-video/scout-notice.js';

const enc = new TextEncoder();
const stream = (id) => JSON.parse(readFileSync(new URL(`../scripts/demo-video/streams/${id}.json`, import.meta.url), 'utf8'));
const task = (id) => JSON.parse(readFileSync(new URL(`../bench/tasks/${id}.json`, import.meta.url), 'utf8'));

// Serves a recorded attempt per request, chunk boundaries exactly as Gemini sent them; records request bodies.
function replay(rec) {
  const bodies = [];
  let n = 0;
  const fetch = async (url, init) => {
    bodies.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    const a = rec.attempts[n++];
    return new Response(new ReadableStream({ start(c) { for (const ch of a.chunks) c.enqueue(enc.encode(ch.text)); c.close(); } }), { status: a.status });
  };
  return { fetch, bodies };
}
async function runRecorded(id) {
  const rec = stream(id);
  const page = noticePage(task(id));
  const { fetch, bodies } = replay(rec);
  const deltas = [];
  const r = await generateStructured({
    fetch, model: rec.model, apiKey: 'test-key', system: TENDER_SYSTEM,
    prompt: buildTenderPrompt({ ...page, profile: DEFAULT_PROFILE, today: rec.today }),
    schema: TENDER_SCHEMA, semantic: (d) => tenderSemantics(d, { today: rec.today }),
    onDelta: (d) => deltas.push(d),
  });
  return { r, rec, bodies, deltas };
}

test('real reply (Luton, 105838): streams, valid on the first try, bid at 70 with medium confidence', async () => {
  const { r, bodies, deltas } = await runRecorded('105838-2026');
  assert.equal(r.ok, true);
  assert.equal(r.firstTryValid, true);
  assert.equal(r.retried, false);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0].url, /:streamGenerateContent\?alt=sse$/);
  assert.equal(bodies[0].headers['x-goog-api-key'], 'test-key'); // key in a header, never in the URL
  assert.equal(bodies[0].body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(bodies[0].body.generationConfig.responseJsonSchema, wireSchema(TENDER_SCHEMA));
  assert.ok(deltas.length > 3, 'renders progressively while streaming');
  assert.ok(deltas.some((d) => d.partial?.title && !d.partial?.fit), 'title shows before the verdict arrives');
  assert.deepEqual({ verdict: r.data.fit.verdict, score: r.data.fit.score, confidence: r.data.fit.confidence }, { verdict: 'bid', score: 70, confidence: 'medium' });
  assert.equal(r.data.value.amount, null); // not on the page, so not invented
  assert.equal(r.data.deadline, '2027-01-08');
  assert.ok(r.costUsd > 0 && r.costUsd < 0.01);
});

test('real reply (Edinburgh, 103079): schema violation caught, ONE retry carrying the error, then valid', async () => {
  const { r, bodies } = await runRecorded('103079-2026');
  assert.equal(r.ok, true);
  assert.equal(r.firstTryValid, false);
  assert.equal(r.retried, true);
  assert.equal(r.attempts.length, 2);
  assert.deepEqual(r.attempts[0].errors, ['$.title: longer than 200 chars (247)']);
  assert.deepEqual(r.attempts[1].errors, []);
  // The retry resends the conversation: the bad reply as the model's turn, then the exact error list.
  const turns = bodies[1].body.contents;
  assert.equal(turns.at(-2).role, 'model');
  assert.match(turns.at(-1).parts[0].text, /\$\.title: longer than 200 chars \(247\)/);
  assert.ok(r.data.title.length <= 200);
});

test('maxLength is enforced on the client: it is not sent on the wire, the validator still catches it', () => {
  const wire = JSON.stringify(wireSchema(TENDER_SCHEMA));
  assert.ok(!wire.includes('"maxLength"'));
  const long = { ...validBrief(), title: 'x'.repeat(201) };
  assert.deepEqual(validate(TENDER_SCHEMA, long), ['$.title: longer than 200 chars (201)']);
});

function validBrief(over = {}) {
  return {
    is_tender: true, notice_type: 'tender', title: 'Cloud hosting and managed services', buyer: { name: 'Northshire ICB', country: 'GB' },
    reference: 'NICB-1', value: { amount: 1200000, currency: 'GBP', basis: 'estimated' }, deadline: '2027-01-30', location: 'Northshire, UK',
    cpv_codes: ['72317000'], eligibility: ['ISO 27001'], requirements_source: 'listed_on_page', summary: 'Host and run the platform.',
    fit: { score: 78, verdict: 'bid', confidence: 'high', rationale: 'Core services match.', risks: [] }, ...over,
  };
}
const fit = (f) => ({ fit: { ...validBrief().fit, ...f } });
const rules = (d, today = '2026-12-22') => tenderSemantics(d, { today });

test('the valid brief passes schema and every rule', () => {
  assert.deepEqual(validate(TENDER_SCHEMA, validBrief()), []);
  assert.deepEqual(rules(validBrief()), []);
});

test('rule: verdict and score must agree (bid 60-100, consider 35-80, skip 0-50)', () => {
  assert.match(rules(validBrief(fit({ score: 22 })))[0], /22 is inconsistent with verdict "bid" \(expected 60-100\)/);
  assert.match(rules(validBrief(fit({ verdict: 'consider', score: 90, confidence: 'medium' })))[0], /expected 35-80/);
  assert.match(rules(validBrief(fit({ verdict: 'skip', score: 55, confidence: 'medium' })))[0], /expected 0-50/);
  assert.deepEqual(rules(validBrief(fit({ verdict: 'consider', score: 60 }))), []);
});

test('rule: value needs a currency, and a missing value has basis "unknown"', () => {
  assert.ok(rules(validBrief({ value: { amount: 5, currency: null, basis: 'estimated' } })).some((e) => e.startsWith('$.value.currency')));
  assert.ok(rules(validBrief({ value: { amount: null, currency: null, basis: 'estimated' } })).some((e) => e.startsWith('$.value.basis')));
});

test('rule: a page that is not a tender must be "skip"', () => {
  const e = rules(validBrief({ is_tender: false, ...fit({ verdict: 'consider', score: 50, confidence: 'low' }) }));
  assert.ok(e.includes('$.fit.verdict: must be "skip" when is_tender is false'));
});

test('rule: requirements_source must match the eligibility list', () => {
  assert.ok(rules(validBrief({ requirements_source: 'in_documents' })).some((e) => e.includes('must be "listed_on_page" when eligibility lists')));
  assert.ok(rules(validBrief({ eligibility: [] })).some((e) => e.includes('cannot be "listed_on_page" when eligibility is empty')));
});

test('rule: no high confidence, and a bid capped at 75, when value or requirements are hidden', () => {
  const blind = validBrief({ eligibility: [], requirements_source: 'in_documents', value: { amount: null, currency: null, basis: 'unknown' } });
  const e = rules(blind);
  assert.ok(e.some((x) => x.includes('cannot be "high" because pass/fail requirements are not on the page and the value is not stated')));
  assert.ok(e.some((x) => x.includes('78 is too sure for a bid') && x.includes('(max 75)')));
  // Hidden facts lower score and confidence, never the verdict: a capped bid is fine.
  assert.deepEqual(rules({ ...blind, ...fit({ score: 75, confidence: 'medium' }) }), []);
});

test('rule: a passed deadline cannot be "bid" (judged as of the given day)', () => {
  const late = validBrief({ deadline: '2026-12-01' });
  assert.ok(rules(late).some((e) => e.includes('deadline 2026-12-01 has passed')));
  assert.deepEqual(rules(late, '2026-11-30'), []);
  assert.deepEqual(rules({ ...late, notice_type: 'contract_award' }), []);
});

test('check(): broken JSON, schema errors and rule errors all come back as one error list', () => {
  const sem = (d) => tenderSemantics(d, { today: '2026-12-22' });
  assert.match(check('{"is_tender": tru', TENDER_SCHEMA, sem).errors[0], /^not valid JSON/);
  assert.ok(check(JSON.stringify({ ...validBrief(), notice_type: 'memo' }), TENDER_SCHEMA, sem).errors[0].includes('$.notice_type: must be one of'));
  assert.ok(check('```json\n' + JSON.stringify(validBrief(fit({ score: 10 }))) + '\n```', TENDER_SCHEMA, sem).errors[0].includes('inconsistent with verdict'));
});

test('quota errors: retry delay and per-day quota are read from Gemini\'s 429 body', async () => {
  const body = '{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]},{"retryDelay":"37s"}]}}';
  await assert.rejects(
    generateStructured({ fetch: async () => new Response(body, { status: 429 }), model: 'gemini-3.8-flash', apiKey: 'k', system: 's', prompt: 'p', schema: TENDER_SCHEMA }),
    (e) => e.status === 429 && e.retryAfterS === 37 && e.dailyQuota === true,
  );
  const perMinute = '{"error":{"code":429,"details":[{"retryDelay":"5s"}]}}';
  await assert.rejects(
    generateStructured({ fetch: async () => new Response(perMinute, { status: 429, headers: { 'retry-after': '9' } }), model: 'gemini-3.8-flash', apiKey: 'k', system: 's', prompt: 'p', schema: TENDER_SCHEMA }),
    (e) => e.retryAfterS === 9 && !e.dailyQuota,
  );
});

test('prompt: profile, date and page are included; very long pages are cut at 40k chars', () => {
  const p = buildTenderPrompt({ url: 'https://x/1', title: 'T', text: 'a'.repeat(50_000), today: '2026-12-22' });
  assert.ok(p.startsWith(`Bidder profile: ${DEFAULT_PROFILE}\nToday: 2026-12-22`));
  assert.ok(p.includes('[…truncated]'));
  assert.ok(p.length < 41_000);
});

// Prices used for the benchmark (Gemini 3.8 Flash doubles on 2027-01-01: update PRICES and this test together).
test('cost: list prices per 1M tokens for both benchmarked models', () => {
  assert.equal(costUsd('gemini-3.8-flash', { input: 1_000_000, output: 0 }), 0.75);
  assert.equal(costUsd('gemini-3.8-flash', { input: 0, output: 1_000_000 }), 3.75);
  assert.equal(costUsd('gemini-3.5-flash-lite', { input: 1_000_000, output: 1_000_000 }), 2.8);
});
