import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, decodeEntities } from '../src/core/sources/rss.js';
import { isAiTitle, normalizeHN } from '../src/core/sources/hn.js';
import { normalizeHF } from '../src/core/sources/hf.js';
import { scoreItems, dedupe, pickDiverse } from '../src/core/rank.js';
import { parsePicks, describeError } from '../src/core/llm.js';
import { canonicalUrl, isSafeHttpUrl } from '../src/core/http.js';
import { buildDigest } from '../src/core/pipeline.js';
import { SOURCES } from '../src/core/config.js';

const NOW = Date.parse('2026-12-06T08:00:00Z');
const H = 3600_000;

test('RSS 2.0 with CDATA and entities', () => {
  const xml = `<rss><channel><title>x</title>
    <item><title><![CDATA[GPT-6 &amp; friends]]></title><link>https://openai.com/index/gpt-6/</link>
      <pubDate>Sat, 05 Dec 2026 09:00:00 GMT</pubDate><description>&lt;p&gt;We are releasing&#8230;&lt;/p&gt;</description></item>
    <item><title>No link</title></item>
  </channel></rss>`;
  const items = parseFeed(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'GPT-6 & friends');
  assert.equal(items[0].link, 'https://openai.com/index/gpt-6/');
  assert.equal(items[0].publishedAt, Date.parse('2026-12-05T09:00:00Z'));
  assert.match(items[0].desc, /We are releasing…/);
});

test('Atom entries pick the alternate link', () => {
  const xml = `<feed><entry><title type="html">Gemini 4</title>
    <link rel="self" href="https://x/self"/><link rel="alternate" href="https://blog.google/gemini-4"/>
    <updated>2026-12-05T10:00:00Z</updated><summary>s</summary></entry></feed>`;
  const [e] = parseFeed(xml);
  assert.equal(e.link, 'https://blog.google/gemini-4');
});

test('decodeEntities handles numeric and named', () => {
  assert.equal(decodeEntities('&#x2014;&#39;&quot;&bogus;'), '—\'"&bogus;');
});

test('AI title filter: acronyms are case-sensitive', () => {
  for (const t of ['Show HN: An LLM that writes SQL', 'OpenAI releases o5', 'Fine-tuning Llama on a laptop', 'New AI chip from Nvidia'])
    assert.ok(isAiTitle(t), t);
  for (const t of ['She said hi to the mail team', 'Rust 2.0 released', 'The html spec is weird', 'Styling the mouse cursor with CSS'])
    assert.ok(!isAiTitle(t), t);
});

test('HN normalisation: Ask HN without url falls back to discussion', () => {
  const it = normalizeHN({ objectID: '1', title: 'Ask HN: best LLM?', points: 100, num_comments: 40, created_at_i: NOW / 1000 });
  assert.equal(it.url, 'https://news.ycombinator.com/item?id=1');
  assert.equal(it.engagement, 120);
});

test('HF normalisation tolerates missing fields', () => {
  assert.equal(normalizeHF({}), null);
  const it = normalizeHF({ paper: { id: '2612.1', title: 'X', upvotes: 9, ai_summary: 'sum' }, numComments: 2 });
  assert.equal(it.engagement, 10);
  assert.equal(it.snippet, 'sum');
});

test('canonicalUrl strips tracking, www, trailing slash, hash', () => {
  assert.equal(canonicalUrl('https://www.Example.com/a/?utm_source=x&id=2#top'), 'example.com/a?id=2');
  assert.equal(canonicalUrl('not a url'), '');
  assert.ok(!isSafeHttpUrl('javascript:alert(1)'));
});

const mk = (o) => ({ id: o.id, source: o.source, title: o.title, url: o.url ?? `https://e.com/${o.id}`, discussUrl: o.url ?? `https://e.com/${o.id}`, engagement: o.eng ?? null, meta: '', publishedAt: NOW - (o.age ?? 1) * H, snippet: '' });

test('scoring: fresher and more-engaged wins; percentile is per source', () => {
  const s = scoreItems(
    [mk({ id: 'a', source: 'hn', title: 'a', eng: 500 }), mk({ id: 'b', source: 'hn', title: 'b', eng: 40 }),
     mk({ id: 'c', source: 'hf', title: 'c', eng: 5 }), mk({ id: 'd', source: 'hn', title: 'd', eng: 500, age: 30 })],
    SOURCES, { halfLifeHours: 18, now: NOW });
  const by = Object.fromEntries(s.map((x) => [x.id, x.score]));
  assert.ok(by.a > by.b);
  assert.ok(by.a > by.d, 'decay');
  assert.ok(by.c > by.b, 'lone HF paper is top of its own source');
});

test('dedupe merges same URL across sources and boosts', () => {
  const items = scoreItems([
    mk({ id: 'hn:1', source: 'hn', title: 'OpenAI releases GPT-6', url: 'https://openai.com/index/gpt-6?utm_source=hn', eng: 900 }),
    mk({ id: 'openai:x', source: 'openai', title: 'Introducing GPT-6', url: 'https://openai.com/index/gpt-6/' }),
    mk({ id: 'hn:2', source: 'hn', title: 'Unrelated LLM post', eng: 50 }),
  ], SOURCES, { halfLifeHours: 18, now: NOW });
  const out = dedupe(items);
  assert.equal(out.length, 2);
  const merged = out.find((o) => o.also.length);
  assert.equal(merged.also.length, 1);
});

test('dedupe merges near-identical titles', () => {
  const items = scoreItems([
    mk({ id: 'a', source: 'hn', title: 'DeepSeek V5 open weights released today', eng: 300 }),
    mk({ id: 'b', source: 'hn', title: 'DeepSeek V5 open weights released', eng: 100 }),
  ], SOURCES, { halfLifeHours: 18, now: NOW });
  assert.equal(dedupe(items).length, 1);
});

test('dedupe never merges different versions or thin overlaps', () => {
  const items = scoreItems([
    mk({ id: 'a', source: 'hn', title: 'OpenAI releases GPT-5 model', eng: 300 }),
    mk({ id: 'b', source: 'hn', title: 'OpenAI releases GPT-6 model', eng: 100 }),
    mk({ id: 'c', source: 'hn', title: 'Claude agents', eng: 100 }),
    mk({ id: 'd', source: 'hn', title: 'Claude agents', eng: 90 }),
  ], SOURCES, { halfLifeHours: 18, now: NOW });
  assert.equal(dedupe(items).length, 3); // identical short titles merge, versions don't
});

test('pickDiverse caps per source then back-fills', () => {
  const r = ['hn', 'hn', 'hn', 'hf', 'hn'].map((s, i) => ({ id: String(i), source: s }));
  assert.deepEqual(pickDiverse(r, 3, 2).map((x) => x.id), ['0', '1', '3']);
  assert.deepEqual(pickDiverse(r.slice(0, 3), 3, 2).map((x) => x.id), ['0', '1', '2']);
});

test('parsePicks drops hallucinated and duplicate ids, clamps category', () => {
  const cands = [mk({ id: 'hn:1', source: 'hn', title: 't1' }), mk({ id: 'hn:2', source: 'hn', title: 't2' })];
  const text = '```json\n' + JSON.stringify({ picks: [
    { id: 'hn:9', headline: 'fake' }, { id: 'hn:2', headline: 'H2', summary: 's', why: 'w', category: 'gossip' },
    { id: 'hn:2', headline: 'dup' }, { id: 'hn:1', headline: 'H1', summary: 's', why: 'w', category: 'research' },
  ] }) + '\n```';
  const p = parsePicks(text, cands, 5);
  assert.deepEqual(p.map((x) => x.id), ['hn:2', 'hn:1']);
  assert.equal(p[0].category, 'other');
});

test('release metadata: manifest, package.json and release-please manifest agree', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = async (p) => JSON.parse(await readFile(new URL(`../${p}`, import.meta.url)));
  const [m, p, rp] = await Promise.all([read('extensions/ai-pulse/manifest.json'), read('package.json'), read('.release-please-manifest.json')]);
  assert.equal(m.version, p.version);
  assert.equal(rp['.'], m.version);
  assert.match(m.version, /^\d+\.\d+\.\d+$/, 'Chrome needs a plain dotted version (no pre-release tags)');
});

test('arXiv identity: HN linking the PDF merges with the HF paper page', () => {
  assert.equal(canonicalUrl('https://arxiv.org/pdf/2612.01234v2'), 'arxiv:2612.01234');
  assert.equal(canonicalUrl('https://huggingface.co/papers/2612.01234'), 'arxiv:2612.01234');
  assert.equal(canonicalUrl('https://www.alphaxiv.org/abs/2612.01234'), 'arxiv:2612.01234');
  const hn = normalizeHN({ objectID: '9', title: 'Sparse attention at 1M tokens [pdf]', url: 'https://arxiv.org/pdf/2612.01234v2', points: 300, num_comments: 80, created_at_i: NOW / 1000 });
  const hf = normalizeHF({ paper: { id: '2612.01234', title: 'Sparse Attention at One Million Tokens', upvotes: 120 } });
  assert.equal(hn.kind, 'paper');
  assert.equal(hf.url, 'https://arxiv.org/abs/2612.01234');
  const merged = dedupe(scoreItems([hn, hf], SOURCES, { halfLifeHours: 48, now: NOW }));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].also.length, 1);
});

test('non-arXiv HN links stay news', () => {
  assert.equal(normalizeHN({ objectID: '1', title: 'OpenAI ships X', url: 'https://openai.com/x', points: 1, num_comments: 0, created_at_i: 0 }).kind, 'news');
  assert.equal(normalizeHF({ paper: { id: 'some-non-arxiv-slug', title: 'T' } }).url, 'https://huggingface.co/papers/some-non-arxiv-slug');
});

// ---- end-to-end with a fake network ----
const HN_TITLES = ['Mistral ships open-weight reasoning model', 'Why LLM evals keep lying to us', 'Ollama adds speculative decoding',
  'A tiny transformer in 200 lines of C', 'Anthropic publishes interpretability results', 'Nvidia earnings beat on AI demand',
  'Show HN: RAG over my email', 'DeepSeek cuts API prices again', 'Fine-tuning Qwen on a single GPU', 'Agents need better sandboxes',
  'Copilot workspace hits general availability'];
const hnHits = Array.from({ length: 12 }, (_, i) => ({
  objectID: String(i), title: i === 11 ? 'Show HN: my woodworking blog' : HN_TITLES[i],
  url: `https://site${i}.com/p`, points: 40 + i * 50, num_comments: i * 10, created_at_i: (NOW - i * H) / 1000,
}));
const hfPapers = Array.from({ length: 6 }, (_, i) => ({ paper: { id: `2612.0000${i}`, title: ['Sparse attention at scale','Diffusion for code','Long-context retrieval benchmark','Small models that reason','Video world models','Tokenizer-free LMs'][i], upvotes: i * 10, summary: 'abs' } }));
const rss = `<rss><channel><item><title>Introducing Model X</title><link>https://openai.com/index/x/</link><pubDate>${new Date(NOW - 5 * H).toUTCString()}</pubDate></item>
<item><title>Old post</title><link>https://openai.com/index/old/</link><pubDate>${new Date(NOW - 500 * H).toUTCString()}</pubDate></item></channel></rss>`;

// The gateway streams (alt=sse). Fakes return a plain generateContent body; re-frame it as one SSE event.
async function asSSE(res) {
  if (!res.ok) return res;
  const body = await res.json();
  body.candidates[0].finishReason ??= 'STOP';
  return new Response(`data: ${JSON.stringify(body)}\n\n`, { status: 200 });
}

function fakeFetch({ gemini, fireworks } = {}) {
  return async (url, init) => {
    const u = String(url);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.startsWith('https://hn.algolia.com')) return json({ hits: hnHits });
    if (u.startsWith('https://huggingface.co')) return json(hfPapers);
    if (u.startsWith('https://openai.com')) return new Response(rss);
    if (u.startsWith('https://deepmind.google')) return new Response('nope', { status: 503 });
    if (u.startsWith('https://blog.google')) return new Response('<rss></rss>');
    if (u.startsWith('https://api.fireworks.ai')) return fireworks(JSON.parse(init.body), new Headers(init.headers));
    if (u.startsWith('https://generativelanguage')) return asSSE(await gemini(JSON.parse(init.body), /models\/([^:]+):/.exec(u)[1]));
    throw new Error('unexpected ' + u);
  };
}

test('pipeline: heuristic mode survives a failing source and filters noise', async () => {
  const d = await buildDigest({ fetchImpl: fakeFetch(), cfg: {}, now: NOW });
  assert.equal(d.items.length, 5);
  assert.equal(d.rankedBy, 'heuristic');
  assert.equal(d.sourceStatus.deepmind.ok, false);
  assert.ok(!d.items.some((i) => /woodworking/.test(i.title)));
  assert.ok(!d.items.some((i) => i.title === 'Old post'));
  assert.equal(d.schema, 2, 'digest carries its schema so updates can force a refresh');
  assert.ok(d.items.every((i) => i.kind !== 'paper'), 'papers never take news slots');
  assert.equal(d.papers.length, 5);
  assert.ok(d.papers.every((p) => p.kind === 'paper'));
  assert.ok(d.papers[0].url.startsWith('https://arxiv.org/abs/'), 'papers link to arXiv');
});

test('pipeline: Gemini picks are used and short answers are back-filled', async () => {
  let sent;
  const systems = [];
  const gemini = (body) => {
    sent = body;
    systems.push(body.systemInstruction.parts[0].text);
    const ids = JSON.parse(body.contents[0].parts[0].text.split('\n').at(-1)).map((c) => c.id);
    const picks = ids.slice(0, 3).map((id) => ({ id, headline: 'H ' + id, summary: 's', why: 'w', category: 'research' }));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ picks }) }] } }] }));
  };
  const d = await buildDigest({ fetchImpl: fakeFetch({ gemini }), cfg: { geminiApiKey: 'k' }, now: NOW });
  assert.equal(sent.generationConfig.responseMimeType, 'application/json');
  assert.ok(!('temperature' in sent.generationConfig), 'Gemini 3.x ignores sampling params');
  assert.equal(d.items.length, 5);
  assert.equal(d.items.filter((i) => i.headline.startsWith('H ')).length, 3);
  assert.match(d.rankedBy, /gemini.*\+ heuristic/);
  assert.equal(systems.length, 4, 'a short answer fails minItems, so each tab retries once with the error');
  assert.ok(systems.some((t) => /research editor/.test(t)));
  assert.equal(d.papers.filter((p) => p.headline.startsWith('H ')).length, 3);
});

test('pipeline: thinkingConfig 400 retries without it; 500 falls back to heuristic', async () => {
  let calls = 0;
  const gemini400 = (body) => {
    calls++;
    assert.ok(body.generationConfig.responseJsonSchema, 'schema is always sent');
    if (body.generationConfig.thinkingConfig) return new Response('bad thinking', { status: 400 });
    const ids = JSON.parse(body.contents[0].parts[0].text.split('\n').at(-1)).map((c) => c.id);
    const picks = ids.slice(0, 5).map((id) => ({ id, headline: 'H', summary: 's', why: 'w', category: 'other' }));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ picks }) }] } }] }));
  };
  const d1 = await buildDigest({ fetchImpl: fakeFetch({ gemini: gemini400 }), cfg: { geminiApiKey: 'k' }, now: NOW });
  assert.equal(calls, 4, 'news + papers, each retried once without thinkingConfig');
  assert.equal(d1.items.length, 5);

  const d2 = await buildDigest({ fetchImpl: fakeFetch({ gemini: () => new Response('boom', { status: 500 }) }), cfg: { geminiApiKey: 'k' }, now: NOW });
  assert.equal(d2.rankedBy, 'heuristic');
  assert.match(d2.llmError, /HTTP 500/);
});

// ---- backup models ----
const pickAll = (body) => {
  const ids = JSON.parse(body.contents[0].parts[0].text.split('\n').at(-1)).map((c) => c.id);
  const n = Number(/^N = (\d+)/.exec(body.contents[0].parts[0].text)[1]);
  const picks = ids.slice(0, n).map((id) => ({ id, headline: 'H', summary: 's', why: 'w', category: 'other' }));
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ picks }) }] } }] }));
};
const overloaded = () => new Response('{ "error": { "code": 503, "message": "This model is currently experiencing high demand." } }', { status: 503 });
const run = (gemini, cfg = {}) => buildDigest({ fetchImpl: fakeFetch({ gemini }), cfg: { geminiApiKey: 'k', geminiModel: 'primary', fallbackModels: ['backup-1', 'backup-2'], ...cfg }, now: NOW });

test('backup models: a 503 moves to the next model once, with no error on the digest', async () => {
  const calls = [];
  const d = await run((body, model) => { calls.push(model); return model === 'primary' ? overloaded() : pickAll(body); });
  assert.deepEqual(calls.sort(), ['backup-1', 'backup-1', 'primary', 'primary'], 'one try per model per tab: retries would burn the free quota');
  assert.equal(d.rankedBy, 'backup-1');
  assert.equal(d.llmError, null, 'the reader got a Gemini ranking, so no banner');
  assert.match(d.llmFallback, /^news: primary overloaded \(HTTP 503\) \| papers: primary/);
});

test('backup models: daily quota, a retired model, a dropped connection and a mid-stream 503 all move on', async () => {
  const midStream = () => new Response(JSON.stringify({ error: { code: 503, message: 'overloaded' }, candidates: [{}] }));
  const cases = [
    () => new Response('{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}', { status: 429 }),
    () => new Response('not found', { status: 404 }),
    () => { throw new TypeError('Failed to fetch'); },
    midStream,
  ];
  for (const fail of cases) {
    const d = await run((body, model) => (model === 'primary' ? fail() : pickAll(body)));
    assert.equal(d.rankedBy, 'backup-1');
    assert.equal(d.llmError, null);
  }
});

test('backup models: a rejected key stops at the first model', async () => {
  const calls = [];
  const d = await run((_b, model) => { calls.push(model); return new Response('{"error":{"message":"API key not valid"}}', { status: 403 }); });
  assert.deepEqual([...new Set(calls)], ['primary']);
  assert.match(d.llmError, /API key rejected/);
});

test('backup models: when all fail, the digest is heuristic and the error is readable, not raw JSON', async () => {
  const d = await run(overloaded);
  assert.equal(d.rankedBy, 'heuristic');
  assert.equal(d.items.length, 5);
  assert.equal(d.llmError.split(' | ')[0], 'news: primary overloaded (HTTP 503); backup-1 overloaded (HTTP 503); backup-2 overloaded (HTTP 503)');
  assert.doesNotMatch(d.llmError, /[{}"]/);
  assert.equal(d.llmFallback, null);
});

test('backup models: a primary that is also in the backup list is tried once', async () => {
  const calls = [];
  await run((_b, model) => { calls.push(model); return overloaded(); }, { geminiModel: 'backup-1' });
  assert.deepEqual(calls.sort(), ['backup-1', 'backup-1', 'backup-2', 'backup-2']);
});

test('describeError: a bad key sent back as a 400 is still named as a key problem', () => {
  assert.equal(describeError(Object.assign(new Error('HTTP 400 from x: API key not valid'), { status: 400 })), 'API key rejected (HTTP 400)');
  assert.equal(describeError(new DOMException('x', 'TimeoutError')), 'timed out');
});

// ---- last backup from another provider ----
const deepseekOk = (body) => {
  const user = body.messages.at(-1).content;
  const ids = JSON.parse(user.split('\n').at(-1)).map((c) => c.id).slice(0, Number(/^N = (\d+)/.exec(user)[1]));
  const content = JSON.stringify({ picks: ids.map((id) => ({ id, headline: 'D', summary: 's', why: 'w', category: 'other' })) });
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
};
const runBoth = (gemini, fireworks, cfg) => buildDigest({ fetchImpl: fakeFetch({ gemini, fireworks }), cfg: { geminiApiKey: 'g', fireworksApiKey: 'f', geminiModel: 'primary', fallbackModels: ['backup-1'], ...cfg }, now: NOW });

test('last backup: DeepSeek ranks when every Gemini model is down, with its own key', async () => {
  const seen = [];
  const d = await runBoth(overloaded, (body, headers) => { seen.push([body.model, headers.get('authorization'), headers.get('x-goog-api-key')]); return deepseekOk(body); });
  assert.deepEqual(seen[0], ['accounts/fireworks/models/deepseek-v4p1-flash', 'Bearer f', null]);
  assert.equal(seen.length, 2, 'one call per tab');
  assert.equal(d.rankedBy, 'deepseek-v4p1-flash');
  assert.equal(d.items[0].headline, 'D');
  assert.equal(d.llmError, null);
});

test('last backup: a rejected Gemini key skips the other Gemini models but not DeepSeek', async () => {
  const gemini = [];
  const d = await runBoth((_b, model) => { gemini.push(model); return new Response('no', { status: 403 }); }, deepseekOk);
  assert.deepEqual([...new Set(gemini)], ['primary']);
  assert.equal(d.rankedBy, 'deepseek-v4p1-flash');
});

test('last backup: never called when Gemini works or when there is no Fireworks key', async () => {
  const never = () => assert.fail('Fireworks was called');
  assert.equal((await runBoth((b) => pickAll(b), never)).rankedBy, 'primary');
  const d = await runBoth(overloaded, never, { fireworksApiKey: '' });
  assert.equal(d.rankedBy, 'heuristic');
  assert.doesNotMatch(d.llmError, /deepseek/);
});
