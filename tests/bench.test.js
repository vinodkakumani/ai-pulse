import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTask, overlap, summarise, toMarkdown } from '../bench/score.js';
import { htmlToText } from '../bench/html-text.js';

const gold = { title: 'Cloud hosting and managed services', buyer: 'Northshire ICB', amount: 1200000, currency: 'GBP', deadline: '2027-01-30', cpv: '72317000' };
const data = { title: 'Lot 1 - Cloud hosting and managed services', buyer: { name: 'NHS Northshire ICB' }, value: { amount: 1200000, currency: 'GBP' }, deadline: '2027-01-30', cpv_codes: ['72317000-4'], fit: { verdict: 'bid' } };

test('scoreTask: all fields right, labelled verdict right → success', () => {
  const s = scoreTask(data, gold, { verdict: 'bid' });
  assert.equal(s.success, true);
  assert.equal(s.fieldsScored, 6);
});

test('scoreTask: wrong deadline or invented value fails; null gold is skipped', () => {
  assert.equal(scoreTask({ ...data, deadline: '2027-01-31' }, gold).success, false);
  const noValue = { ...gold, amount: null, currency: null };
  assert.equal(scoreTask(data, noValue).fieldsScored, 4);
  assert.equal(scoreTask(undefined, gold).success, false);
  assert.equal(scoreTask(data, gold, { verdict: 'skip' }).success, false);
});

test('overlap is recall over gold tokens', () => {
  assert.equal(overlap('Cloud hosting & managed services (Lot 2)', 'Cloud hosting and managed services'), 1);
  assert.ok(overlap('Road resurfacing', 'Cloud hosting') < 0.5);
});

test('summarise + markdown', () => {
  const runs = [
    { ok: true, firstTryValid: true, attempts: 1, ttftMs: 300, latencyMs: 2000, usage: { input: 3000, output: 500 }, costUsd: 0.004, score: scoreTask(data, gold) },
    { ok: true, firstTryValid: false, attempts: 2, ttftMs: 350, latencyMs: 4100, usage: { input: 6500, output: 900 }, costUsd: 0.008, score: scoreTask(data, gold) },
  ];
  const s = summarise('gemini-3.8-flash', runs);
  assert.equal(s.validRate, 100);
  assert.equal(s.firstTryRate, 50);
  assert.equal(s.fixedByRetry, 1);
  assert.equal(s.costPerTask, 0.006);
  const md = toMarkdown({ summary: [s], tasks: [{ group: 'it' }], repeat: 1, today: '2026-12-13', stamp: 'x', labelled: 0 });
  assert.match(md, /\| `gemini-3.8-flash` \| 100% \| 100% \| 50% \| 1\/1 \|/);
});

test('htmlToText keeps main content and decodes entities', () => {
  const t = htmlToText('<html><body><nav>menu</nav><main><h1>Title</h1><p>Value &pound;1,000&nbsp;excl.</p><script>x()</script><ul><li>A</li><li>B</li></ul></main></body></html>');
  assert.equal(t, 'Title\nValue £1,000 excl.\nA\nB');
});
