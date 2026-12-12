import { fetchWithTimeout } from './http.js';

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

function schemaFor(profile) {
  return {
    type: 'object',
    properties: {
      picks: {
        type: 'array',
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

async function callGemini(fetchImpl, { apiKey, model, timeoutMs, thinkingLevel }, profile, prompt, withSchema) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: profile.system + COMMON }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: withSchema
      ? { responseMimeType: 'application/json', responseJsonSchema: schemaFor(profile) }
      : { responseMimeType: 'application/json' },
  };
  if (thinkingLevel) body.generationConfig.thinkingConfig = { thinkingLevel };
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: 'POST',
    timeoutMs,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text) throw new Error(`Gemini returned no text (finishReason: ${data?.candidates?.[0]?.finishReason ?? 'n/a'})`);
  return text;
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

/** Returns up to n enriched picks. Throws on transport errors so the caller can fall back. */
export async function rankWithGemini(fetchImpl, cfg, candidates, n, now = Date.now(), kind = 'news') {
  const profile = PROFILES[kind];
  const opts = { apiKey: cfg.geminiApiKey, model: cfg.geminiModel, timeoutMs: 30_000, thinkingLevel: cfg.thinkingLevel };
  const prompt = buildPrompt(candidates, n, now);
  let text;
  try {
    text = await callGemini(fetchImpl, opts, profile, prompt, true);
  } catch (e) {
    // Older/other models may reject responseJsonSchema or thinkingConfig with a 400;
    // retry once in plain JSON mode with the model's default thinking.
    if (!/HTTP 400/.test(e.message)) throw e;
    text = await callGemini(fetchImpl, { ...opts, thinkingLevel: '' }, profile, `${prompt}\n\nRespond as {"picks":[{"id","headline","summary","why","category"}]} with category one of: ${profile.categories.join(', ')}`, false);
  }
  return parsePicks(text, candidates, n, profile.categories);
}
