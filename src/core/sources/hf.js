import { fetchWithTimeout } from '../http.js';

/** Hugging Face Daily Papers: community-curated, upvoted arXiv papers. */
export async function fetchHF(fetchImpl, cfg) {
  const res = await fetchWithTimeout(fetchImpl, 'https://huggingface.co/api/daily_papers', {
    timeoutMs: cfg.fetchTimeoutMs,
  });
  const items = await res.json();
  return (Array.isArray(items) ? items : []).map(normalizeHF).filter(Boolean);
}

export function normalizeHF(item) {
  const p = item?.paper;
  if (!p?.id || !(p.title || item.title)) return null;
  const upvotes = p.upvotes ?? 0;
  const comments = item.numComments ?? 0;
  const summary = (p.ai_summary || p.summary || item.summary || '').replace(/\s+/g, ' ').trim();
  return {
    id: `hf:${p.id}`,
    source: 'hf',
    title: (p.title || item.title).replace(/\s+/g, ' ').trim(),
    url: `https://huggingface.co/papers/${p.id}`,
    discussUrl: `https://huggingface.co/papers/${p.id}`,
    engagement: upvotes + 0.5 * comments,
    meta: `${upvotes} upvotes${p.githubStars ? ` · ${p.githubStars}★ repo` : ''}`,
    publishedAt: Date.parse(p.submittedOnDailyAt || item.publishedAt || p.publishedAt) || Date.now(),
    snippet: summary.slice(0, 280),
  };
}
