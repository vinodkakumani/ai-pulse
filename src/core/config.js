// Shared defaults. Everything in src/core is runtime-agnostic (Chrome SW, Node, Cloudflare Workers):
// no chrome.* and no DOM, `fetch` is always injected. That keeps the "move it to a server cron later" path free.

// Bump whenever the stored digest's shape changes. A digest with another schema is refreshed on
// install/update/startup, so users never sit on an old-shape digest until the next scheduled run.
export const DIGEST_SCHEMA = 2; // 2 = adds `papers`

export const DEFAULTS = Object.freeze({
  geminiApiKey: '',
  // Cheapest current GA model is plenty for "pick 5 of 25 and write one line each".
  // Switch to gemini-3.8-flash in Options if you want better judgement.
  geminiModel: 'gemini-3.5-flash-lite',
  runHour: 8, // local hour for the daily refresh
  topN: 5,
  hnMinPoints: 30,
  hnWindowHours: 36,
  rssWindowHours: 72,
  halfLifeHours: 18,
  maxPerSourceInTop: 2,
  llmCandidates: 25,
  topPapers: 5,
  paperHalfLifeHours: 48, // papers stay relevant longer than news
  paperCandidates: 20,
  fetchTimeoutMs: 10_000,
});

// weight = how much we trust a source's signal relative to the others
export const SOURCES = Object.freeze({
  hn: { label: 'Hacker News', weight: 1.0 },
  hf: { label: 'HF Papers', weight: 0.8 },
  openai: { label: 'OpenAI', weight: 1.1, rss: 'https://openai.com/news/rss.xml' },
  deepmind: { label: 'DeepMind', weight: 1.1, rss: 'https://deepmind.google/blog/rss.xml' },
  googleai: { label: 'Google AI', weight: 0.9, rss: 'https://blog.google/technology/ai/rss/' },
});
