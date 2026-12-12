import { fetchWithTimeout } from '../http.js';

// MV3 service workers have no DOMParser, so this is a small, tolerant RSS 2.0 / Atom extractor.
// It only pulls the 5 fields we need and stops after `limit` items, so an 880 KB feed costs ~1 ms.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const stripTags = (s) => s.replace(/<[^>]+>/g, ' ');

// Strip, decode, strip again: many feeds put entity-escaped HTML (&lt;p&gt;…) in <description>,
// which only becomes markup after decoding. Decoding happens exactly once.
function clean(s = '') {
  const unwrapped = s.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');
  return stripTags(decodeEntities(stripTags(unwrapped))).replace(/\s+/g, ' ').trim();
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}

function atomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1]);
  const pick = links.find((a) => /rel=["']alternate["']/i.test(a)) ?? links.find((a) => !/rel=/i.test(a)) ?? links[0];
  return pick?.match(/href=["']([^"']+)["']/i)?.[1] ?? '';
}

export function parseFeed(xml, limit = 30) {
  const out = [];
  const re = /<(item|entry)\b[\s\S]*?<\/\1>/gi;
  let m;
  while ((m = re.exec(xml)) && out.length < limit) {
    const b = m[0];
    const title = clean(tag(b, 'title'));
    // clean() already decodes; only the raw Atom href attribute still needs it
    const link = clean(tag(b, 'link')) || decodeEntities(atomLink(b)) || clean(tag(b, 'guid'));
    const date = clean(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date'));
    const desc = clean(tag(b, 'description') || tag(b, 'summary'));
    if (title && link) out.push({ title, link, publishedAt: Date.parse(date) || 0, desc });
  }
  return out;
}

export async function fetchRSS(fetchImpl, sourceKey, feedUrl, cfg, now = Date.now()) {
  const res = await fetchWithTimeout(fetchImpl, feedUrl, { timeoutMs: cfg.fetchTimeoutMs, userAgent: cfg.userAgent });
  const xml = await res.text();
  const cutoff = now - cfg.rssWindowHours * 3600_000;
  return parseFeed(xml)
    .filter((i) => i.publishedAt >= cutoff)
    .map((i) => ({
      id: `${sourceKey}:${i.link}`,
      source: sourceKey,
      kind: 'news',
      title: i.title,
      url: i.link,
      discussUrl: i.link,
      engagement: null, // official posts have no votes; ranked on source weight + recency
      meta: 'Official blog',
      publishedAt: i.publishedAt,
      snippet: i.desc.slice(0, 280),
    }));
}
