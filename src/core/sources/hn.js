import { fetchWithTimeout, arxivId } from '../http.js';

// Case-sensitive acronyms (so "said"/"html" don't match) + case-insensitive terms.
const AI_ACRONYMS = /\b(AI|AGI|ML|LLMs?|GPTs?|RAG|RLHF|NLP|TPUs?|GPUs?|MCP|VLMs?|SLMs?)\b/;
const AI_TERMS = new RegExp(
  '\\b(' +
    [
      'artificial intelligence', 'machine learning', 'deep learning', 'neural', 'transformer',
      'diffusion', 'language model', 'reasoning model', 'foundation model', 'multimodal',
      'fine-?tun\\w*', 'inference', 'embeddings?', 'agents?', 'agentic', 'chatbots?',
      'openai', 'anthropic', 'claude', 'gemini', 'deepmind', 'mistral', 'llama', 'qwen',
      'deepseek', 'grok', 'xai', 'hugging ?face', 'copilot', 'chatgpt', 'sora', 'veo',
      'nvidia', 'cuda', 'pytorch', 'jax', 'vllm', 'ollama', 'perplexity',
    ].join('|') +
    ')\\b',
  'i',
);

export const isAiTitle = (title) => AI_ACRONYMS.test(title) || AI_TERMS.test(title);

/**
 * One request: every HN story in the window above the points floor, AI-filtered locally.
 * Algolia caps hitsPerPage at 1000; a 36h window above 30 points is ~150-300 stories.
 */
export async function fetchHN(fetchImpl, cfg, now = Date.now()) {
  const since = Math.floor(now / 1000) - cfg.hnWindowHours * 3600;
  const url =
    'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=1000' +
    `&numericFilters=${encodeURIComponent(`created_at_i>${since},points>=${cfg.hnMinPoints}`)}` +
    '&attributesToRetrieve=objectID,title,url,points,num_comments,created_at_i' +
    '&attributesToHighlight=none';
  const res = await fetchWithTimeout(fetchImpl, url, { timeoutMs: cfg.fetchTimeoutMs, userAgent: cfg.userAgent });
  const { hits = [] } = await res.json();
  return hits.filter((h) => h.title && isAiTitle(h.title)).map(normalizeHN);
}

export function normalizeHN(h) {
  const discussUrl = `https://news.ycombinator.com/item?id=${h.objectID}`;
  return {
    id: `hn:${h.objectID}`,
    source: 'hn',
    kind: arxivId(h.url) ? 'paper' : 'news',
    title: h.title.trim(),
    url: h.url || discussUrl, // Ask/Show HN have no url
    discussUrl,
    engagement: (h.points ?? 0) + 0.5 * (h.num_comments ?? 0),
    meta: `${h.points ?? 0} pts · ${h.num_comments ?? 0} comments`,
    publishedAt: h.created_at_i * 1000,
    snippet: '',
  };
}
