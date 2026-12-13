import test from 'node:test';
import assert from 'node:assert/strict';
import { generateStructured, validate, wireSchema, parsePartialJson, check } from '../src/core/gateway/index.js';
import { TENDER_SCHEMA, tenderSemantics } from '../src/core/tender/index.js';

const enc = new TextEncoder();
// Build a streaming Response whose body yields the given SSE frames in small, awkward chunks.
function sseResponse(frames) {
  const raw = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('');
  const chunks = raw.match(/[\s\S]{1,7}/g);
  return new Response(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } }), { status: 200 });
}
const geminiFrames = (text, usage = { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 }) => [
  ...text.match(/[\s\S]{1,9}/g).map((t) => ({ candidates: [{ content: { parts: [{ text: t }] } }] })),
  { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }], usageMetadata: usage },
];
const anthropicFrames = (text) => [
  { type: 'message_start', message: { usage: { input_tokens: 200, cache_read_input_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ...text.match(/[\s\S]{1,9}/g).map((t) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })),
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 40 } },
  { type: 'message_stop' },
];

const SCHEMA = { type: 'object', required: ['n', 'tag'], properties: { n: { type: 'integer', minimum: 1, maximum: 5 }, tag: { type: 'string', enum: ['a', 'b'] } } };

test('validator reports paths, ranges, enums, formats, extra keys', () => {
  assert.deepEqual(validate(SCHEMA, { n: 3, tag: 'a' }), []);
  const errs = validate({ ...SCHEMA, additionalProperties: false }, { n: 9, tag: 'z', x: 1 });
  assert.ok(errs.some((e) => e.includes('$.n: above maximum')));
  assert.ok(errs.some((e) => e.includes('$.tag: must be one of')));
  assert.ok(errs.some((e) => e.includes('unexpected property "x"')));
  assert.deepEqual(validate({ type: 'string', format: 'date' }, '2026-02-30'), ['$: not a valid date']);
  assert.deepEqual(validate({ anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }] }, null), []);
});

test('wireSchema strips client-only keywords and closes objects', () => {
  const w = wireSchema(TENDER_SCHEMA);
  const s = JSON.stringify(w);
  for (const k of ['minimum', 'maximum', 'maxLength', 'minLength', 'pattern', 'maxItems']) assert.ok(!s.includes(`"${k}":`), k);
  assert.equal(w.properties.buyer.additionalProperties, false);
});

test('partial JSON parser renders growing prefixes', () => {
  const full = JSON.stringify({ title: 'Cloud migration', fit: { score: 72, risks: ['a', 'b'] } });
  let last;
  for (let i = 1; i <= full.length; i++) {
    const p = parsePartialJson(full.slice(0, i));
    if (p !== undefined) last = p;
  }
  assert.deepEqual(last, JSON.parse(full));
  assert.equal(parsePartialJson('{"title":"Clo').title, 'Clo');
  assert.deepEqual(parsePartialJson('```json\n{"a":1'), { a: 1 });
  assert.deepEqual(parsePartialJson('{"a":[1,{"b":'), { a: [1] });
});

test('gemini: streams deltas, validates first try, prices usage incl. thinking', async () => {
  const deltas = [];
  const r = await generateStructured({
    fetch: async () => sseResponse(geminiFrames('{"n":2,"tag":"b"}')),
    model: 'gemini-3.8-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA,
    onDelta: (d) => deltas.push(d.partial),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, { n: 2, tag: 'b' });
  assert.equal(r.attempts.length, 1);
  assert.ok(deltas.length > 1, 'streamed in several deltas');
  assert.deepEqual(r.usage, { input: 100, output: 25 });
  assert.equal(r.costUsd, (100 * 0.75 + 25 * 3.75) / 1e6);
});

test('anthropic: invalid first reply → one retry carrying the errors → valid', async () => {
  const bodies = [];
  const replies = ['{"n":9,"tag":"b"}', '{"n":4,"tag":"b"}'];
  const r = await generateStructured({
    fetch: async (url, init) => { bodies.push({ url, init, body: JSON.parse(init.body) }); return sseResponse(anthropicFrames(replies[bodies.length - 1])); },
    model: 'claude-haiku-5-5', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA,
  });
  assert.equal(r.ok, true);
  assert.equal(r.retried, true);
  assert.equal(r.firstTryValid, false);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(bodies[0].init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(bodies[0].body.output_config.format.type, 'json_schema');
  const retryMsgs = bodies[1].body.messages;
  assert.equal(retryMsgs.length, 3);
  assert.equal(retryMsgs[1].role, 'assistant');
  assert.match(retryMsgs[2].content, /\$\.n: above maximum 5/);
  assert.deepEqual(r.usage, { input: 400, output: 80 });
});

test('gives up after exactly one retry', async () => {
  let calls = 0;
  const r = await generateStructured({
    fetch: async () => { calls++; return sseResponse(geminiFrames('not json')); },
    model: 'gemini-3.8-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA,
  });
  assert.equal(calls, 2);
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /not valid JSON/);
});

test('HTTP errors surface with status', async () => {
  await assert.rejects(
    generateStructured({ fetch: async () => new Response('quota', { status: 429 }), model: 'gemini-3.8-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA }),
    (e) => e.status === 429,
  );
});

test('tender semantics catch cross-field contradictions', () => {
  const d = {
    is_tender: true, notice_type: 'tender', title: 'Cloud hosting', buyer: { name: 'NHS X', country: 'GB' }, reference: null,
    value: { amount: 500000, currency: null, basis: 'estimated' }, deadline: '2026-01-10', location: null, cpv_codes: ['72000000'],
    eligibility: [], requirements_source: 'in_documents', summary: 'x', fit: { score: 20, verdict: 'bid', confidence: 'high', rationale: 'r', risks: [] },
  };
  assert.deepEqual(validate(TENDER_SCHEMA, d), []);
  const e = tenderSemantics(d, { today: '2026-12-13' });
  assert.equal(e.length, 4, e.join('\n')); // missing currency, score/verdict band, past deadline, high confidence while blind
  const { errors } = check(JSON.stringify(d), TENDER_SCHEMA, (x) => tenderSemantics(x, { today: '2026-12-13' }));
  assert.equal(errors.length, 4);
  const sure = { ...d, value: { amount: 500000, currency: 'GBP', basis: 'estimated' }, deadline: '2027-01-30', fit: { ...d.fit, score: 85, confidence: 'medium' } };
  assert.deepEqual(tenderSemantics(sure, { today: '2026-12-13' }), ['$.fit.score: 85 is too sure for a bid where pass/fail requirements are not on the page (max 75)']);
  const seen = { ...sure, eligibility: ['ISO 27001'], requirements_source: 'listed_on_page', fit: { ...sure.fit, confidence: 'high' } };
  assert.deepEqual(tenderSemantics(seen, { today: '2026-12-13' }), []);
});
