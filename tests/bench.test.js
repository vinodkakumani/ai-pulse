import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTask, overlap, summarise, toMarkdown } from '../bench/score.js';
import { releaseToText } from '../bench/ocds-text.js';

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
  const lab = (label, ok) => ({ label, ok: true, attempts: 1, usage: {}, score: { fields: {}, fieldsCorrect: 0, fieldsScored: 0, verdict: ok, success: ok } });
  const always = summarise('m', [lab('skip', true), lab('skip', true), lab('skip', true), lab('bid', false), lab('consider', false)]);
  assert.equal(always.verdictAccuracy, 60);
  assert.equal(always.verdictBalanced, 33.3, 'always-skip gets a third');
  const md = toMarkdown({ summary: [s], tasks: [{ group: 'it' }], repeat: 1, today: '2026-12-13', stamp: 'x', labelled: 0 });
  assert.match(md, /\| `gemini-3.8-flash` \| 2\/2 \| 100% \| 100% \| 50% \| 1\/1 \|/);
});

test('releaseToText renders a readable notice with UK money/dates and distractor dates', () => {
  const t = releaseToText({
    id: '116914-2026', ocid: 'ocds-h6vhtk-0abc', date: '2026-12-10T09:00:00Z',
    buyer: { name: 'Cabinet Office' },
    parties: [{ name: 'Cabinet Office', roles: ['buyer'], address: { locality: 'London', postalCode: 'SW1A 2AS', countryName: 'United Kingdom' } }],
    tender: {
      title: 'Data platform', description: 'Build it. D&amp;B score needed.', lots: [{ id: '1', contractPeriod: { durationInDays: 1080 } }], value: { amount: 1200000, currency: 'GBP' },
      classification: { id: '72000000', description: 'IT services' },
      tenderPeriod: { endDate: '2027-01-30T12:00:00+00:00' }, contractPeriod: { startDate: '2027-04-01T00:00:00+01:00', endDate: '2030-03-31T23:59:59+01:00' },
      selectionCriteria: { criteria: [{ type: 'economic', description: 'Turnover of £2m' }] },
    },
  });
  assert.match(t, /£1,200,000 excluding VAT/);
  assert.match(t, /Tender submission deadline\n30 January 2027, 12:00pm/);
  assert.match(t, /Contract term \(estimated\)\n1 April 2027 to 31 March 2030/);
  assert.match(t, /## Lots\nLot 1\nContract term \(estimated\): 3 years/);
  assert.match(t, /D&B score/);
  assert.match(t, /- economic: Turnover of £2m/);
  assert.match(t, /Cabinet Office\nLondon, SW1A 2AS, United Kingdom/);
});
