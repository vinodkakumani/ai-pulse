import { DEFAULTS, SOURCES } from './config.js';
import { fetchHN } from './sources/hn.js';
import { fetchHF } from './sources/hf.js';
import { fetchRSS } from './sources/rss.js';
import { scoreItems, dedupe, pickDiverse } from './rank.js';
import { rankWithGemini } from './llm.js';

/**
 * fetch all sources in parallel → score → dedupe → (Gemini picks | heuristic top-N).
 * Pure function of (fetch, cfg, now): runs unchanged in a Worker/Node cron when this goes multi-user.
 */
export async function buildDigest({ fetchImpl = fetch, cfg: userCfg = {}, now = Date.now() } = {}) {
  const cfg = { ...DEFAULTS, ...userCfg };
  const t0 = performance.now();

  const jobs = [
    ['hn', () => fetchHN(fetchImpl, cfg, now)],
    ['hf', () => fetchHF(fetchImpl, cfg)],
    ...Object.entries(SOURCES)
      .filter(([, s]) => s.rss)
      .map(([k, s]) => [k, () => fetchRSS(fetchImpl, k, s.rss, cfg, now)]),
  ];
  const settled = await Promise.allSettled(jobs.map(([, run]) => run()));

  const items = [];
  const sourceStatus = {};
  settled.forEach((r, i) => {
    const key = jobs[i][0];
    if (r.status === 'fulfilled') {
      items.push(...r.value);
      sourceStatus[key] = { ok: true, count: r.value.length };
    } else {
      sourceStatus[key] = { ok: false, error: String(r.reason?.message ?? r.reason) };
    }
  });
  if (!items.length) throw new Error('All sources failed: ' + JSON.stringify(sourceStatus));

  const ranked = dedupe(scoreItems(items, SOURCES, { halfLifeHours: cfg.halfLifeHours, now }));
  const candidates = pickDiverse(ranked, Math.min(cfg.llmCandidates, ranked.length), Math.ceil(cfg.llmCandidates / 2));

  let picks = null, rankedBy = 'heuristic', llmError = null;
  if (cfg.geminiApiKey) {
    try {
      picks = await rankWithGemini(fetchImpl, cfg, candidates, cfg.topN, now);
      rankedBy = cfg.geminiModel;
    } catch (e) {
      llmError = String(e.message ?? e);
    }
  }
  if (!picks || picks.length < cfg.topN) {
    const have = new Set((picks ?? []).map((p) => p.id));
    const fill = pickDiverse(ranked.filter((r) => !have.has(r.id)), cfg.topN - (picks?.length ?? 0), cfg.maxPerSourceInTop)
      .map((r) => ({ ...r, headline: r.title, summary: r.snippet ? r.snippet.slice(0, 200) : '', why: '', category: null }));
    picks = [...(picks ?? []), ...fill];
    if (rankedBy !== 'heuristic' && fill.length) rankedBy += ' + heuristic';
  }

  return {
    generatedAt: now,
    rankedBy,
    llmError,
    sourceStatus,
    stats: { fetched: items.length, unique: ranked.length, ms: Math.round(performance.now() - t0) },
    items: picks.map(({ score, ...rest }) => ({ ...rest, score: Math.round(score * 1000) / 1000 })),
  };
}
