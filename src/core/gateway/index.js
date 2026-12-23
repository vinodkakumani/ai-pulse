// LLM gateway: one call = stream a reply, parse it, validate it against a JSON Schema, and retry
// exactly once with the validation errors if it fails. Returns the data plus the metrics we report
// (TTFT, latency, tokens, cost, attempts). Runtime-agnostic: fetch is injected, no chrome.* / DOM.

import { validate, wireSchema } from './schema.js';
import { parsePartialJson, stripFence } from './partial-json.js';
import { providerFor } from './providers.js';
import { costUsd } from './pricing.js';

export { validate, wireSchema, parsePartialJson, costUsd };

/** Strict parse + schema + optional semantic checks. Returns { data, errors }. */
export function check(text, schema, semantic) {
  let data;
  try {
    data = JSON.parse(stripFence(text));
  } catch (e) {
    return { data: undefined, errors: [`not valid JSON: ${e.message}`] };
  }
  const errors = validate(schema, data);
  if (!errors.length && semantic) errors.push(...semantic(data));
  return { data, errors };
}

export const retryPrompt = (errors) =>
  `Your previous reply failed validation:\n${errors.map((e) => `- ${e}`).join('\n')}\n\nReturn the complete corrected JSON object only, matching the schema exactly.`;

/**
 * @param {object} o
 * @param {typeof fetch} o.fetch
 * @param {string} o.model           e.g. 'gemini-3.8-flash' | 'claude-haiku-5-5'
 * @param {string} o.apiKey
 * @param {string} o.system
 * @param {string} o.prompt
 * @param {object} o.schema          full JSON Schema (client-side constraints included)
 * @param {(data:any)=>string[]} [o.semantic]  extra checks beyond JSON Schema (cross-field rules)
 * @param {(ev:{attempt:number,text:string,partial:any})=>void} [o.onDelta]  streaming callback
 * @param {number} [o.maxAttempts=2] 1 initial try + 1 retry with the error, per the spec
 * @param {object} [o.providerOptions] e.g. { thinkingLevel } for Gemini, { effort } for Claude, maxTokens
 */
export async function generateStructured(o) {
  const { model, schema, semantic, onDelta, maxAttempts = 2 } = o;
  const provider = providerFor(model, o.provider);
  const wire = wireSchema(schema);
  const messages = [{ role: 'user', text: o.prompt }];
  const usage = { input: 0, output: 0 };
  const attempts = [];
  const t0 = performance.now();
  let ttftMs = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ta = performance.now();
    let text = '';
    let stopReason = 'unknown';
    for await (const ev of provider.stream(o.fetch, { ...o.providerOptions, apiKey: o.apiKey, model, system: o.system, messages, schema: wire, fullSchema: schema, signal: o.signal })) {
      if (ev.type === 'text') {
        ttftMs ??= performance.now() - t0;
        text += ev.text;
        onDelta?.({ attempt, text, partial: parsePartialJson(text) });
      } else {
        usage.input += ev.usage.input;
        usage.output += ev.usage.output;
        if (ev.usage.cachedInput) usage.cachedInput = (usage.cachedInput ?? 0) + ev.usage.cachedInput;
        stopReason = ev.stopReason;
      }
    }
    const { data, errors } = check(text, schema, semantic);
    if (stopReason !== 'end' && errors.length) errors.unshift(`generation stopped early (${stopReason})`);
    attempts.push({ attempt, ms: Math.round(performance.now() - ta), stopReason, errors });
    if (!errors.length) return result({ ok: true, data, text });
    if (attempt === maxAttempts) return result({ ok: false, data, text, errors });
    messages.push({ role: 'assistant', text }, { role: 'user', text: retryPrompt(errors) });
  }

  function result(r) {
    return {
      ...r,
      model,
      provider: provider.id,
      attempts,
      retried: attempts.length > 1,
      firstTryValid: attempts[0].errors.length === 0,
      ttftMs: ttftMs == null ? null : Math.round(ttftMs),
      latencyMs: Math.round(performance.now() - t0),
      usage,
      costUsd: costUsd(model, usage),
    };
  }
}
