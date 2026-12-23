import { generateStructured } from './gateway/index.js';
import { providerFor } from './gateway/providers.js';

// One editor profile per tab. Each gets its own instructions and category set; the transport is shared.
export const PROFILES = {
  news: {
    categories: ['model release', 'research', 'tooling', 'product', 'policy', 'business', 'infra', 'other'],
    fields: {
      headline: 'plain, specific headline, max 12 words, no clickbait',
      summary: 'one sentence, max 30 words: what happened and the concrete detail that matters',
      why: 'max 15 words: why an AI practitioner should care',
    },
    system: `You are the editor of a daily AI briefing for engineers and builders.
From the candidate list, choose the stories that matter most today for someone who builds with AI.
Prefer: new models/weights, notable research results, important tools/infra, major policy or industry moves.
Reject: items that are not actually about AI, opinion pieces without news, duplicates of a story already picked, and pure hype.`,
  },
  papers: {
    categories: ['language models', 'agents', 'reasoning', 'multimodal', 'vision', 'reinforcement learning', 'efficiency', 'safety', 'robotics', 'other'],
    fields: {
      headline: 'plain-English title, max 12 words; keep the method name if it is the paper\'s identity',
      summary: 'one sentence, max 30 words: what they did and the headline result',
      why: 'max 15 words: who should read it and why',
    },
    system: `You are the research editor of a daily AI briefing for engineers and builders.
From the candidate papers, choose the ones most worth an AI practitioner's reading time today.
Prefer: new methods with strong results, released weights/code/datasets, surprising findings, papers the community is actively discussing.
Reject: incremental benchmark tweaks, surveys without new insight, papers that are not about AI/ML, and duplicates.`,
  },
};

const COMMON = `
"signal" shows how strongly that item's own community reacted; "sources" > 1 means several outlets covered it.
Only use facts present in the candidate's title/snippet. Never invent numbers, names or claims.
Return exactly N picks, best first, each id copied verbatim from the candidates.`;

function schemaFor(profile, n) {
  return {
    type: 'object',
    properties: {
      picks: {
        type: 'array',
        minItems: n,
        maxItems: n,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'id of the chosen candidate, copied exactly' },
            headline: { type: 'string', description: profile.fields.headline },
            summary: { type: 'string', description: profile.fields.summary },
            why: { type: 'string', description: profile.fields.why },
            category: { type: 'string', enum: profile.categories },
          },
          required: ['id', 'headline', 'summary', 'why', 'category'],
        },
      },
    },
    required: ['picks'],
  };
}

const ageLabel = (ms, now) => `${Math.max(0, Math.round((now - ms) / 3600_000))}h`;

export function buildPrompt(candidates, n, now = Date.now()) {
  const rows = candidates.map((c) => ({
    id: c.id,
    title: c.title,
    source: c.source,
    sources: 1 + (c.also?.length ?? 0),
    age: ageLabel(c.publishedAt, now),
    signal: c.meta,
    snippet: c.snippet || undefined,
  }));
  return `N = ${n}\n\nCandidates (JSON, pre-sorted by heuristic score):\n${JSON.stringify(rows)}`;
}

export function parsePicks(text, candidates, n, categories = PROFILES.news.categories) {
  const json = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const seen = new Set();
  const picks = [];
  for (const p of json?.picks ?? []) {
    const c = byId.get(p?.id);
    if (!c || seen.has(c.id)) continue; // drop hallucinated or repeated ids
    seen.add(c.id);
    picks.push({
      ...c,
      headline: String(p.headline || c.title).slice(0, 140),
      summary: String(p.summary || '').slice(0, 300),
      why: String(p.why || '').slice(0, 140),
      category: categories.includes(p.category) ? p.category : 'other',
    });
    if (picks.length === n) break;
  }
  return picks;
}

/** Every id must be a real candidate and appear once. Errors go back to the model on the one retry. */
function pickSemantics(candidates) {
  const ids = new Set(candidates.map((c) => c.id));
  return (data) => {
    const seen = new Set();
    const errors = [];
    data.picks.forEach((p, i) => {
      if (!ids.has(p.id)) errors.push(`$.picks[${i}].id: "${p.id}" is not a candidate id`);
      else if (seen.has(p.id)) errors.push(`$.picks[${i}].id: "${p.id}" picked twice`);
      seen.add(p.id);
    });
    return errors;
  };
}

/**
 * Would another model plausibly succeed where this one failed? Yes for overload (5xx), quota (429),
 * a retired model (404), timeouts, dropped connections and unusable replies (no status).
 * No for 400/401/403: the key or the request is bad, and every model of that provider would refuse it.
 */
const worthAnotherModel = (e) => !(e.status >= 400 && e.status < 500) || [404, 408, 429].includes(e.status);

/** Short, readable reason. Raw API bodies are JSON and end up in the popup, so they never go in here. */
export function describeError(e) {
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'timed out';
  if (e.status === 503) return 'overloaded (HTTP 503)';
  if (e.status === 429) return e.dailyQuota ? 'daily quota used up (HTTP 429)' : 'rate limited (HTTP 429)';
  if (e.status === 404) return 'model not available (HTTP 404)';
  if (e.status === 401 || e.status === 403 || (e.status === 400 && /api[ _]key/i.test(e.message))) return `API key rejected (HTTP ${e.status})`;
  if (e.status) return `HTTP ${e.status}`;
  return String(e.message ?? e).slice(0, 120);
}

/**
 * Models to try, in order: cfg.geminiModel, cfg.fallbackModels, then cfg.lastResortModel from another
 * provider, which is what still works when all of Gemini is down. Models without a key are left out.
 */
const keyFor = (cfg, model) => (providerFor(model).id === 'fireworks' ? cfg.fireworksApiKey : cfg.geminiApiKey);
export const modelChain = (cfg) => [...new Set([cfg.geminiModel, ...(cfg.fallbackModels ?? []), cfg.lastResortModel])].filter((m) => m && keyFor(cfg, m));

const shortName = (model) => model.split('/').at(-1); // "accounts/fireworks/models/x" → "x", for the popup and logs

/**
 * Up to n enriched picks from the first model in the chain that answers.
 * Returns { picks, model, failures }, where failures lists the models that were skipped and why.
 * Throws once no model is left, so the caller can fall back to the heuristic ranking.
 */
export async function rankWithLlm(fetchImpl, cfg, candidates, n, now = Date.now(), kind = 'news') {
  const failures = [];
  const refused = new Set(); // providers that rejected the key or the request
  for (const model of modelChain(cfg)) {
    const provider = providerFor(model).id;
    if (refused.has(provider)) continue;
    try {
      return { picks: await rankWithModel(fetchImpl, cfg, model, candidates, n, now, kind), model: shortName(model), failures };
    } catch (e) {
      failures.push(`${shortName(model)} ${describeError(e)}`);
      if (!worthAnotherModel(e)) refused.add(provider);
    }
  }
  throw new Error(failures.join('; '));
}

/** One model via the gateway: streamed, schema-validated, one retry with the errors. */
async function rankWithModel(fetchImpl, cfg, model, candidates, n, now, kind) {
  const profile = PROFILES[kind];
  const want = Math.min(n, candidates.length);
  const isGemini = providerFor(model).id === 'gemini';
  const call = (thinkingLevel) =>
    generateStructured({
      fetch: fetchImpl,
      model,
      apiKey: keyFor(cfg, model),
      system: profile.system + COMMON,
      prompt: buildPrompt(candidates, want, now),
      schema: schemaFor(profile, want),
      semantic: pickSemantics(candidates),
      // DeepSeek on Fireworks: 23 s at p95, and replies cut off at 4096 tokens in 2 of 33 benchmark calls.
      providerOptions: isGemini ? { thinkingLevel } : { maxTokens: 8192 },
      signal: AbortSignal.timeout(isGemini ? 45_000 : 90_000),
    });
  let r;
  try {
    r = await call(cfg.thinkingLevel);
  } catch (e) {
    // Older/other models may reject thinkingConfig with a 400; retry once with the model's default.
    if (e.status !== 400 || !cfg.thinkingLevel || !isGemini) throw e;
    r = await call('');
  }
  // Even a reply that failed validation twice is salvageable: parsePicks drops bad ids, and the
  // pipeline back-fills short answers from the heuristic ranking.
  if (r.data === undefined) throw new Error(`reply unusable after retry: ${r.errors.join('; ')}`);
  return parsePicks(JSON.stringify(r.data), candidates, n, profile.categories);
}
