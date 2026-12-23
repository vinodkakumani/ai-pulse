// Shared defaults. Everything in src/core is runtime-agnostic (Chrome SW, Node, Cloudflare Workers):
// no chrome.* and no DOM, `fetch` is always injected. That keeps the "move it to a server cron later" path free.

// Bump whenever the stored digest's shape changes. A digest with another schema is refreshed on
// install/update/startup, so users never sit on an old-shape digest until the next scheduled run.
export const DIGEST_SCHEMA = 2; // 2 = adds `papers`

// Where the shared digest lives. Set this to your deployed Worker URL (see worker/README.md).
// Empty = no hosted digest yet, so every install falls back to running the pipeline locally.
export const HOSTED_DIGEST_URL = 'https://ai-pulse.ai-pulse-worker.workers.dev/digest.json';

export const DEFAULTS = Object.freeze({
  // 'hosted': fetch the shared digest the server cron builds (no key, no per-user LLM calls).
  // 'local' : run the whole pipeline in the browser with the user's own Gemini key (or heuristics).
  mode: HOSTED_DIGEST_URL ? 'hosted' : 'local',
  geminiApiKey: '',
  // Cheapest current GA model is plenty for "pick 5 of 25 and write one line each".
  // Switch to gemini-3.8-flash in Options if you want better judgement.
  geminiModel: 'gemini-3.5-flash-lite',
  // Tried in order when geminiModel is overloaded, out of quota, retired or unusable. Same key.
  // Each model has its own quota and its own capacity, so moving on beats retrying a busy model.
  fallbackModels: Object.freeze(['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash']),
  // Another provider, for when all of Gemini is down. Only the server sets fireworksApiKey, so the
  // extension never calls it (no setting and no host permission for it).
  lastResortModel: 'accounts/fireworks/models/deepseek-v4p1-flash',
  fireworksApiKey: '',
  // "pick 5 of 25 and write one line each" needs little reasoning; low thinking cuts latency and cost.
  // Empty string = model default. Dropped automatically if a model rejects it.
  thinkingLevel: 'low',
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
  // Some feeds reject requests without a User-Agent. Browsers set their own (and ignore this);
  // the Worker sets one that identifies the bot.
  userAgent: '',
});

// weight = how much we trust a source's signal relative to the others
export const SOURCES = Object.freeze({
  hn: { label: 'Hacker News', weight: 1.0 },
  hf: { label: 'HF Papers', weight: 0.8 },
  openai: { label: 'OpenAI', weight: 1.1, rss: 'https://openai.com/news/rss.xml' },
  deepmind: { label: 'DeepMind', weight: 1.1, rss: 'https://deepmind.google/blog/rss.xml' },
  googleai: { label: 'Google AI', weight: 0.9, rss: 'https://blog.google/technology/ai/rss/' },
});
