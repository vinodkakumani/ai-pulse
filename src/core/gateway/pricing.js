// USD per 1M tokens, standard paid tier, text, prompts under the long-context threshold.
// Sources (checked 2026-12-13): aistudio.google.com/docs/pricing, platform.claude.com pricing.
// Gemini 3.6/3.8 Flash prices double on 2027-01-01; update this table then.
export const PRICES = {
  'gemini-3.8-flash': { in: 0.75, out: 3.75 },
  'gemini-3.6-flash': { in: 0.75, out: 3.75 },
  'gemini-3.5-flash-lite': { in: 0.3, out: 2.5 },
  'gemini-3.1-flash-lite': { in: 0.25, out: 1.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
};

/** Cost in USD for one usage record ({input, output} tokens; output includes thinking). */
export function costUsd(model, { input = 0, output = 0 } = {}) {
  const p = PRICES[model];
  if (!p) return null;
  return (input * p.in + output * p.out) / 1e6;
}
