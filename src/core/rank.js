import { canonicalUrl } from './http.js';

const LN2 = Math.LN2;
const NO_ENGAGEMENT_PERCENTILE = 0.6; // official lab posts: assume above-median interest

/**
 * Engagement isn't comparable across sources (HN points ≠ HF upvotes), so convert to a
 * within-source percentile, then: score = weight × (0.35 + pct) × 2^(-age / halfLife).
 */
export function scoreItems(items, sources, { halfLifeHours, now = Date.now() }) {
  const bySource = new Map();
  for (const it of items) {
    if (it.engagement == null) continue;
    (bySource.get(it.source) ?? bySource.set(it.source, []).get(it.source)).push(it.engagement);
  }
  for (const arr of bySource.values()) arr.sort((a, b) => a - b);

  return items.map((it) => {
    const arr = bySource.get(it.source);
    const pct = it.engagement == null || !arr ? NO_ENGAGEMENT_PERCENTILE : percentile(arr, it.engagement);
    const ageH = Math.max(0, (now - it.publishedAt) / 3600_000);
    const decay = Math.exp((-ageH / halfLifeHours) * LN2);
    const weight = sources[it.source]?.weight ?? 1;
    return { ...it, score: weight * (0.35 + pct) * decay };
  });
}

// fraction of values strictly below v, with ties counted half (mid-rank); arr is sorted
function percentile(arr, v) {
  if (arr.length === 1) return 1;
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; arr[mid] < v ? (lo = mid + 1) : (hi = mid); }
  const below = lo;
  let eq = 0;
  while (below + eq < arr.length && arr[below + eq] === v) eq++;
  return (below + (eq - 1) / 2) / (arr.length - 1);
}

const STOP = new Set('a an the of to in on for and or with is are from by at as its new how why what we our you your'.split(' '));
const tokens = (t) => new Set(t.toLowerCase().replace(/[^a-z0-9\s.-]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)));
const hasDigit = (w) => /\d/.test(w);

// Title similarity with a guard: tokens containing digits (versions, model sizes) must match,
// so "GPT-5 released" never merges with "GPT-6 released". Needs ≥ 3 shared tokens.
function sameStory(a, b, threshold) {
  if (!a.size || !b.size) return false;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
    else if (hasDigit(x)) return false;
  }
  for (const x of b) if (!a.has(x) && hasDigit(x)) return false;
  if (inter === a.size && a.size === b.size) return true; // identical titles
  return inter >= 3 && inter / (a.size + b.size - inter) >= threshold;
}

/**
 * Merge the same story seen on several sources (e.g. an OpenAI post that's also #1 on HN).
 * Exact canonical-URL match, or title Jaccard ≥ 0.6. Cluster keeps the best-scored item as
 * the primary, records alternates, and gets a 15% boost per extra independent source.
 * An inverted index (token → clusters) means each title is only compared with clusters it shares a
 * token with, instead of every cluster: near-linear rather than O(n²) on a build's few hundred items.
 */
export function dedupe(items, titleThreshold = 0.6) {
  const sorted = [...items].sort((a, b) => b.score - a.score);
  const clusters = [];
  const byUrl = new Map();
  const byToken = new Map(); // token -> indexes of clusters whose primary title has it
  for (const it of sorted) {
    const key = canonicalUrl(it.url);
    const tok = tokens(it.title);
    let c = key && byUrl.get(key);
    if (!c) {
      let best = Infinity; // earliest-created matching cluster, same as a linear scan would pick
      const seen = new Set();
      for (const t of tok) {
        for (const i of byToken.get(t) ?? []) {
          if (i >= best || seen.has(i)) continue;
          seen.add(i);
          if (sameStory(clusters[i].tok, tok, titleThreshold)) best = i;
        }
      }
      if (best !== Infinity) c = clusters[best];
    }
    if (c) {
      c.also.push({ source: it.source, url: it.discussUrl || it.url, meta: it.meta });
      c.sources.add(it.source);
      if (!c.item.snippet && it.snippet) c.item.snippet = it.snippet;
    } else {
      c = { item: { ...it }, tok, also: [], sources: new Set([it.source]) };
      for (const t of tok) (byToken.get(t) ?? byToken.set(t, []).get(t)).push(clusters.length);
      clusters.push(c);
    }
    if (key) byUrl.set(key, c);
  }
  return clusters
    .map((c) => ({ ...c.item, also: c.also, score: c.item.score * 1.15 ** (c.sources.size - 1) }))
    .sort((a, b) => b.score - a.score);
}

/** Top-N with a per-source cap so one source can't take the whole digest. */
export function pickDiverse(ranked, n, maxPerSource) {
  const out = [], counts = {};
  for (const it of ranked) {
    if ((counts[it.source] ?? 0) >= maxPerSource) continue;
    out.push(it);
    counts[it.source] = (counts[it.source] ?? 0) + 1;
    if (out.length === n) return out;
  }
  for (const it of ranked) { // not enough variety: back-fill ignoring the cap
    if (out.length === n) break;
    if (!out.includes(it)) out.push(it);
  }
  return out;
}
