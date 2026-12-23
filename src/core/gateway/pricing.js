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
  // DeepSeek (api-docs.deepseek.com/quick_start/pricing, checked 2026-12-23): PEAK rates, so costs are an
  // upper bound (off-peak is half). Peak = 01:00-04:00 and 06:00-10:00 UTC on weekdays. Cache hits are
  // billed at cachedIn. deepseek-flash is served by DeepSeek-V4.1-Flash-1214.
  'deepseek-flash': { in: 0.3, out: 1.2, cachedIn: 0.006 },
  'deepseek-v4-pro': { in: 1.32, out: 3.96, cachedIn: 0.044 },
  // Fireworks serverless (fireworks.ai/models/deepseek-ai/deepseek-v4p1-flash, checked 2026-12-23).
  'accounts/fireworks/models/deepseek-v4p1-flash': { in: 0.3, out: 1.2, cachedIn: 0.006 },
};

/** Cost in USD for one usage record ({input, output, cachedInput?} tokens; output includes thinking). */
export function costUsd(model, { input = 0, output = 0, cachedInput = 0 } = {}) {
  const p = PRICES[model];
  if (!p) return null;
  const cached = p.cachedIn != null ? Math.min(cachedInput, input) : 0; // input includes cached tokens
  return ((input - cached) * p.in + cached * (p.cachedIn ?? p.in) + output * p.out) / 1e6;
}
