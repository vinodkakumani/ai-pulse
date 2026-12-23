// DeepSeek adapter (OpenAI-compatible Chat Completions). DeepSeek's JSON mode takes no schema, so the
// schema travels in the system prompt and the gateway's validator + one retry do the enforcing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateStructured, costUsd } from '../src/core/gateway/index.js';
import { providerFor, deepseek } from '../src/core/gateway/providers.js';

const enc = new TextEncoder();
// OpenAI-style SSE: content deltas, usage on the LAST content chunk, then [DONE]; awkward 5-byte chunks.
function sse(text, { usage = { prompt_tokens: 1000, completion_tokens: 50, prompt_cache_hit_tokens: 600 }, finish = 'stop', reasoning = false } = {}) {
  const parts = text.match(/[\s\S]{1,8}/g) ?? [''];
  const frames = [];
  if (reasoning) frames.push({ choices: [{ index: 0, delta: { reasoning_content: 'thinking out loud {not json' } }], usage: null });
  parts.forEach((t, i) => frames.push({
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { content: t }, finish_reason: i === parts.length - 1 ? finish : null }],
    usage: i === parts.length - 1 ? usage : null,
  }));
  const raw = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + ': keep-alive\n\ndata: [DONE]\n\n';
  const chunks = raw.match(/[\s\S]{1,5}/g);
  return new Response(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } }), { status: 200 });
}
const SCHEMA = { type: 'object', required: ['title', 'n'], properties: { title: { type: 'string', maxLength: 10 }, n: { type: 'integer', minimum: 1, maximum: 5 } } };

test('deepseek-* models route to the DeepSeek adapter', () => {
  assert.equal(providerFor('deepseek-flash'), deepseek);
  assert.equal(providerFor('deepseek-v4-pro').id, 'deepseek');
  assert.equal(providerFor('gemini-3.8-flash').id, 'gemini');
});

test('request: Chat Completions, bearer key, json_object, thinking off, usage in the stream, FULL schema in the system prompt', async () => {
  let req;
  const r = await generateStructured({
    fetch: async (url, init) => { req = { url, init, body: JSON.parse(init.body) }; return sse('{"title":"ok","n":3}'); },
    model: 'deepseek-flash', apiKey: 'sk-test', system: 'You extract.', prompt: 'Page text', schema: SCHEMA,
  });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'deepseek');
  assert.equal(req.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(req.init.headers.authorization, 'Bearer sk-test');
  assert.deepEqual(req.body.response_format, { type: 'json_object' });
  assert.deepEqual(req.body.thinking, { type: 'disabled' });
  assert.equal(req.body.stream, true);
  assert.deepEqual(req.body.stream_options, { include_usage: true });
  const sys = req.body.messages[0];
  assert.equal(sys.role, 'system');
  assert.match(sys.content, /json/); // DeepSeek rejects JSON mode without the word "json" in the prompt
  assert.ok(sys.content.includes('"maxLength":10'), 'client-only constraints are spelled out, since there is no schema parameter');
  assert.deepEqual(req.body.messages.slice(1), [{ role: 'user', content: 'Page text' }]);
});

test('stream: content deltas render progressively, reasoning_content is ignored, usage and cache hits are priced', async () => {
  const deltas = [];
  const r = await generateStructured({
    fetch: async () => sse('{"title":"ok","n":3}', { reasoning: true }), model: 'deepseek-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA,
    onDelta: (d) => deltas.push(d.text),
  });
  assert.equal(r.ok, true);
  assert.ok(deltas.length > 2 && deltas.every((t) => !t.includes('thinking')));
  assert.deepEqual(r.usage, { input: 1000, output: 50, cachedInput: 600 });
  // 400 uncached × $0.30 + 600 cached × $0.006 + 50 out × $1.20, per 1M (peak rates)
  assert.ok(Math.abs(r.costUsd - (400 * 0.3 + 600 * 0.006 + 50 * 1.2) / 1e6) < 1e-12);
});

test('a schema violation (no server-side schema to stop it) gets ONE retry carrying the errors', async () => {
  const bodies = [];
  const replies = ['{"title":"far too long a title","n":9}', '{"title":"short","n":2}'];
  const r = await generateStructured({
    fetch: async (_u, init) => { bodies.push(JSON.parse(init.body)); return sse(replies[bodies.length - 1]); },
    model: 'deepseek-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA,
  });
  assert.equal(r.ok, true);
  assert.equal(r.retried, true);
  assert.deepEqual(r.attempts[0].errors, ['$.title: longer than 10 chars (20)', '$.n: above maximum 5']);
  const turns = bodies[1].messages;
  assert.equal(turns.at(-2).role, 'assistant');
  assert.match(turns.at(-1).content, /\$\.title: longer than 10 chars/);
});

test('blank content (DeepSeek blanks output it cannot parse as JSON) is invalid and retried', async () => {
  let n = 0;
  const r = await generateStructured({
    fetch: async () => (n++ ? sse('{"title":"ok","n":1}') : sse('   ')), model: 'deepseek-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA,
  });
  assert.equal(r.ok, true);
  assert.match(r.attempts[0].errors[0], /not valid JSON/);
});

test('length cut-off is reported as stopping early', async () => {
  const r = await generateStructured({
    fetch: async () => sse('{"title":"ok","n":', { finish: 'length' }), model: 'deepseek-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA, maxAttempts: 1,
  });
  assert.equal(r.ok, false);
  assert.equal(r.attempts[0].errors[0], 'generation stopped early (length)');
});

test('thinking can be turned on per call via providerOptions', async () => {
  let body;
  await generateStructured({
    fetch: async (_u, init) => { body = JSON.parse(init.body); return sse('{"title":"ok","n":1}'); },
    model: 'deepseek-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA, providerOptions: { thinking: 'low' },
  });
  assert.deepEqual(body.thinking, { type: 'enabled' });
  assert.equal(body.reasoning_effort, 'low');
});

test('HTTP errors keep status and Retry-After', async () => {
  await assert.rejects(
    generateStructured({ fetch: async () => new Response('{"error":{"message":"Rate limit"}}', { status: 429, headers: { 'retry-after': '3' } }), model: 'deepseek-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA }),
    (e) => e.status === 429 && e.retryAfterS === 3,
  );
});

test('cost without cache info falls back to the full input price', () => {
  assert.equal(costUsd('deepseek-flash', { input: 1_000_000, output: 1_000_000 }), 1.5);
});

test('another OpenAI-compatible host can serve DeepSeek via providerOptions.baseUrl', async () => {
  let url;
  await generateStructured({
    fetch: async (u) => { url = u; return sse('{"title":"ok","n":1}'); },
    model: 'deepseek-flash', apiKey: 'k', system: 's', prompt: 'p', schema: SCHEMA, providerOptions: { baseUrl: 'https://llm.example/v1' },
  });
  assert.equal(url, 'https://llm.example/v1/chat/completions');
});

test('Fireworks: accounts/fireworks/* models get schema-constrained decoding with the FULL schema, no DeepSeek thinking param', async () => {
  let req;
  const r = await generateStructured({
    fetch: async (url, init) => { req = { url, body: JSON.parse(init.body), headers: init.headers }; return sse('{"title":"ok","n":2}', { usage: { prompt_tokens: 500, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } } }); },
    model: 'accounts/fireworks/models/deepseek-v4p1-flash', apiKey: 'fw-test', system: 'You extract.', prompt: 'p', schema: SCHEMA,
  });
  assert.equal(r.ok, true);
  assert.equal(r.provider, 'fireworks');
  assert.equal(req.url, 'https://api.fireworks.ai/inference/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer fw-test');
  assert.equal(req.body.response_format.type, 'json_schema');
  assert.deepEqual(req.body.response_format.json_schema.schema, SCHEMA); // lengths included: Fireworks enforces them
  assert.equal(req.body.thinking, undefined);
  assert.match(req.body.messages[0].content, /json/);
  assert.ok(!req.body.messages[0].content.includes('"maxLength"'), 'schema is not duplicated into the prompt');
  assert.deepEqual(r.usage, { input: 500, output: 20, cachedInput: 100 });
  assert.ok(r.costUsd > 0);
});
