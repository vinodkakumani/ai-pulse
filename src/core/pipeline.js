import { DEFAULTS, SOURCES, DIGEST_SCHEMA } from './config.js';
import { fetchHN } from './sources/hn.js';
import { fetchHF } from './sources/hf.js';
import { fetchRSS } from './sources/rss.js';
import { scoreItems, dedupe, pickDiverse } from './rank.js';
import { rankWithLlm, modelChain } from './llm.js';

export const KINDS = Object.freeze(['news', 'papers']); // one per popup tab

/** Digest-level fields derived from the per-tab status, so a server can recombine tabs from two builds. */
export function tabSummary(tabs) {
  const perTab = (key) => KINDS.filter((k) => tabs[k]?.[key]).map((k) => `${k}: ${tabs[k][key]}`).join(' | ') || null;
  return {
    rankedBy: tabs.news.rankedBy,
    llmError: perTab('llmError'), // a tab got no Gemini ranking at all
    llmFallback: perTab('llmFallback'), // a backup model stepped in: not an error, but worth seeing in logs
  };
}

/**
 * fetch all sources in parallel → score → dedupe → (Gemini picks | heuristic top-N).
 * `kinds` limits the ranking (and its Gemini calls) to some tabs; the others come back empty.
 * Pure function of (fetch, cfg, now): runs unchanged in a Worker/Node cron when this goes multi-user.
 */
export async function buildDigest({ fetchImpl = fetch, cfg: userCfg = {}, now = Date.now(), kinds = KINDS } = {}) {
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

  // News and papers are ranked separately: papers keep a longer half-life and get their own editor.
  const isPaper = (it) => it.kind === 'paper';
  const newsRanked = dedupe(scoreItems(items, SOURCES, { halfLifeHours: cfg.halfLifeHours, now }).filter((it) => !isPaper(it)));
  const paperRanked = dedupe(scoreItems(items, SOURCES, { halfLifeHours: cfg.paperHalfLifeHours, now }).filter(isPaper));

  const [news, papers] = await Promise.all([
    select(fetchImpl, cfg, kinds.includes('news') ? newsRanked : [], { kind: 'news', n: cfg.topN, pool: cfg.llmCandidates, now }),
    select(fetchImpl, cfg, kinds.includes('papers') ? paperRanked : [], { kind: 'papers', n: cfg.topPapers, pool: cfg.paperCandidates, now }),
  ]);
  const status = ({ picks, ...rest }) => ({ ...rest, at: now });
  const tabs = { news: status(news), papers: status(papers) };
  const strip = (list) => list.map(({ score, ...rest }) => ({ ...rest, score: Math.round(score * 1000) / 1000 }));

  return {
    schema: DIGEST_SCHEMA,
    generatedAt: now,
    ...tabSummary(tabs),
    tabs,
    sourceStatus,
    stats: { fetched: items.length, unique: newsRanked.length + paperRanked.length, ms: Math.round(performance.now() - t0) },
    items: strip(news.picks),
    papers: strip(papers.picks),
  };
}

/** Gemini picks `n` of the top `pool`; any shortfall (or no key / Gemini error) is filled heuristically. */
async function select(fetchImpl, cfg, ranked, { kind, n, pool, now }) {
  if (!ranked.length) return { picks: [], rankedBy: 'heuristic', llmError: null, llmFallback: null };
  const candidates = pickDiverse(ranked, Math.min(pool, ranked.length), Math.ceil(pool / 2));
  let picks = null, rankedBy = 'heuristic', llmError = null, llmFallback = null;
  if (modelChain(cfg).length) {
    try {
      const r = await rankWithLlm(fetchImpl, cfg, candidates, n, now, kind);
      picks = r.picks;
      rankedBy = r.model;
      llmFallback = r.failures.join('; ') || null;
    } catch (e) {
      llmError = String(e.message ?? e);
    }
  }
  const have = new Set((picks ?? []).map((p) => p.id));
  const short = Math.min(n, ranked.length) - (picks?.length ?? 0);
  if (short > 0) {
    // papers tab is allowed to be all HF papers; news keeps the per-source cap
    const cap = kind === 'papers' ? n : cfg.maxPerSourceInTop;
    const fill = pickDiverse(ranked.filter((r) => !have.has(r.id)), short, cap)
      .map((r) => ({ ...r, headline: r.title, summary: r.snippet ? r.snippet.slice(0, 200) : '', why: '', category: null }));
    picks = [...(picks ?? []), ...fill];
    if (rankedBy !== 'heuristic' && fill.length) rankedBy += ' + heuristic';
  }
  return { picks, rankedBy, llmError, llmFallback };
}
