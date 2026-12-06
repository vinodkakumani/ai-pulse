import { fetchWithTimeout } from './http.js';

const CATEGORIES = ['model release', 'research', 'tooling', 'product', 'policy', 'business', 'infra', 'other'];

const SCHEMA = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'id of the chosen candidate, copied exactly' },
          headline: { type: 'string', description: 'plain, specific headline, max 12 words, no clickbait' },
          summary: { type: 'string', description: 'one sentence, max 30 words: what happened and the concrete detail that matters' },
          why: { type: 'string', description: 'max 15 words: why an AI practitioner should care' },
          category: { type: 'string', enum: CATEGORIES },
        },
        required: ['id', 'headline', 'summary', 'why', 'category'],
      },
    },
  },
  required: ['picks'],
};

const SYSTEM = `You are the editor of a daily AI briefing for engineers and builders.
From the candidate list, choose the stories that matter most today for someone who builds with AI.
Prefer: new models/weights, notable research results, important tools/infra, major policy or industry moves.
Reject: items that are not actually about AI, opinion pieces without news, duplicates of a story already picked, and pure hype.
"engagement_pct" is how strongly that item's own community reacted (0-1); "sources" > 1 means several outlets covered it.
Only use facts present in the candidate's title/snippet. Never invent numbers, names or claims.
Return exactly N picks, best first, each id copied verbatim from the candidates.`;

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

async function callGemini(fetchImpl, { apiKey, model, timeoutMs }, prompt, withSchema) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: withSchema
      ? { responseMimeType: 'application/json', responseJsonSchema: SCHEMA }
      : { responseMimeType: 'application/json' },
  };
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

export function parsePicks(text, candidates, n) {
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
      category: CATEGORIES.includes(p.category) ? p.category : 'other',
    });
    if (picks.length === n) break;
  }
  return picks;
}

/** Returns up to n enriched picks. Throws on transport errors so the caller can fall back. */
export async function rankWithGemini(fetchImpl, cfg, candidates, n, now = Date.now()) {
  const opts = { apiKey: cfg.geminiApiKey, model: cfg.geminiModel, timeoutMs: 30_000 };
  const prompt = buildPrompt(candidates, n, now);
  let text;
  try {
    text = await callGemini(fetchImpl, opts, prompt, true);
  } catch (e) {
    // Older/other models may reject responseJsonSchema with a 400; retry once in plain JSON mode.
    if (!/HTTP 400/.test(e.message)) throw e;
    text = await callGemini(fetchImpl, opts, `${prompt}\n\nRespond as {"picks":[{"id","headline","summary","why","category"}]}`, false);
  }
  return parsePicks(text, candidates, n);
}
