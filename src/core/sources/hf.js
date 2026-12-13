import { fetchWithTimeout, arxivId } from '../http.js';

/** Hugging Face Daily Papers: community-curated, upvoted arXiv papers. */
export async function fetchHF(fetchImpl, cfg) {
  const res = await fetchWithTimeout(fetchImpl, 'https://huggingface.co/api/daily_papers', {
    timeoutMs: cfg.fetchTimeoutMs,
    userAgent: cfg.userAgent,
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
  const hfPage = `https://huggingface.co/papers/${p.id}`;
  const isArxiv = arxivId(hfPage) !== null;
  return {
    id: `hf:${p.id}`,
    source: 'hf',
    kind: 'paper',
    title: (p.title || item.title).replace(/\s+/g, ' ').trim(),
    url: isArxiv ? `https://arxiv.org/abs/${p.id}` : hfPage,
    discussUrl: hfPage,
    engagement: upvotes + 0.5 * comments,
    meta: `${upvotes} upvotes${p.githubStars ? ` · ${p.githubStars}★ repo` : ''}`,
    publishedAt: Date.parse(p.submittedOnDailyAt || item.publishedAt || p.publishedAt) || Date.now(),
    snippet: summary.slice(0, 280),
  };
}
