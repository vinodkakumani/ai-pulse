// Streaming transports. Each provider turns (system, messages, schema) into an async stream of
// { type: 'text', text } deltas followed by one { type: 'done', usage, stopReason }.
// `messages` is provider-neutral: [{ role: 'user' | 'assistant', text }].

import { readSSE } from './sse.js';

async function post(fetchImpl, url, headers, body, signal) {
  const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 300)}`);
    err.status = res.status;
    // Seconds to wait before retrying: Retry-After header, or Gemini's RetryInfo ("retryDelay": "37s").
    const ra = Number(res.headers.get('retry-after')) || Number(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/.exec(text)?.[1]);
    if (ra) err.retryAfterS = ra;
    // A per-day quota (Gemini quotaId "...PerDay...") won't clear by retrying within the run.
    if (res.status === 429 && /PerDay/i.test(text)) err.dailyQuota = true;
    throw err;
  }
  return res;
}

export const gemini = {
  id: 'gemini',
  async *stream(fetchImpl, { apiKey, model, system, messages, schema, thinkingLevel = 'low', maxTokens = 4096, signal }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const generationConfig = { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens: maxTokens };
    if (thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel };
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
      generationConfig,
    };
    const res = await post(fetchImpl, url, { 'x-goog-api-key': apiKey }, body, signal);
    let usage = { input: 0, output: 0 };
    let stopReason = null;
    for await (const { data } of readSSE(res)) {
      if (data.error) throw Object.assign(new Error(`Gemini stream error: ${data.error.message}`), { status: data.error.code });
      const cand = data.candidates?.[0];
      for (const p of cand?.content?.parts ?? []) if (p.text && !p.thought) yield { type: 'text', text: p.text };
      if (cand?.finishReason) stopReason = cand.finishReason;
      const u = data.usageMetadata; // cumulative; last chunk wins. Thinking tokens bill as output.
      if (u) usage = { input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
    }
    yield { type: 'done', usage, stopReason: stopReason === 'STOP' ? 'end' : stopReason?.toLowerCase() ?? 'unknown' };
  },
};

export const anthropic = {
  id: 'anthropic',
  async *stream(fetchImpl, { apiKey, model, system, messages, schema, effort = 'low', maxTokens = 4096, signal }) {
    const body = {
      model,
      max_tokens: maxTokens,
      stream: true,
      system,
      messages: messages.map((m) => ({ role: m.role, content: m.text })),
      output_config: { effort, format: { type: 'json_schema', schema } },
    };
    const headers = {
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      // Required for calls from a browser origin (the extension). The key is the user's own (BYOK).
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    const res = await post(fetchImpl, 'https://api.anthropic.com/v1/messages', headers, body, signal);
    const usage = { input: 0, output: 0 };
    let stopReason = null;
    for await (const { data } of readSSE(res)) {
      switch (data.type) {
        case 'message_start': {
          const u = data.message.usage ?? {};
          usage.input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          break;
        }
        case 'content_block_delta':
          if (data.delta.type === 'text_delta') yield { type: 'text', text: data.delta.text };
          break;
        case 'message_delta':
          if (data.usage?.output_tokens != null) usage.output = data.usage.output_tokens; // cumulative
          if (data.delta?.stop_reason) stopReason = data.delta.stop_reason;
          break;
        case 'error':
          throw new Error(`Anthropic stream error: ${data.error?.type}: ${data.error?.message}`);
      }
    }
    yield { type: 'done', usage, stopReason: stopReason === 'end_turn' ? 'end' : stopReason ?? 'unknown' };
  },
};

export const PROVIDERS = { gemini, anthropic };

/** "claude-*" → anthropic, everything else → gemini. Explicit provider wins. */
export const providerFor = (model, explicit) => PROVIDERS[explicit] ?? (model.startsWith('claude-') ? anthropic : gemini);
