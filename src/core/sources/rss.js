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

const TAG_RE = new Map(); // compiled once per tag name, not once per item
function tag(block, name) {
  let re = TAG_RE.get(name);
  if (!re) TAG_RE.set(name, (re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')));
  const m = block.match(re);
  return m ? m[1] : '';
}

function atomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1]);
  const pick = links.find((a) => /rel=["']alternate["']/i.test(a)) ?? links.find((a) => !/rel=/i.test(a)) ?? links[0];
  return pick?.match(/href=["']([^"']+)["']/i)?.[1] ?? '';
}

const ITEM_RE = /<(item|entry)\b[\s\S]*?<\/\1>/gi;

function parseItem(b) {
  const title = clean(tag(b, 'title'));
  // clean() already decodes; only the raw Atom href attribute still needs it
  const link = clean(tag(b, 'link')) || decodeEntities(atomLink(b)) || clean(tag(b, 'guid'));
  if (!title || !link) return null;
  const date = clean(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date'));
  const desc = clean(tag(b, 'description') || tag(b, 'summary'));
  return { title, link, publishedAt: Date.parse(date) || 0, desc };
}

export function parseFeed(xml, limit = 30) {
  const out = [];
  const re = new RegExp(ITEM_RE);
  let m;
  while (out.length < limit && (m = re.exec(xml))) {
    const it = parseItem(m[0]);
    if (it) out.push(it);
  }
  return out;
}

// Feeds list newest first, so after this many consecutive items older than the window we stop.
const OLD_RUN_TO_STOP = 3;

/**
 * Streams a feed and parses items as they arrive, then cancels the download once it has `limit`
 * items or has passed the time window. Lab feeds are 0.3-1 MB of full post bodies and we need the
 * first handful of items, so this skips most of the decoding and regex work (and the bytes).
 */
export async function readFeed(res, { limit = 30, cutoff = 0 } = {}) {
  if (!res.body?.getReader) return parseFeed(await res.text(), limit).filter((i) => i.publishedAt >= cutoff);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const out = [];
  let buf = '', old = 0, done = false;
  try {
    while (!done) {
      const chunk = await reader.read();
      done = chunk.done;
      buf += done ? dec.decode() : dec.decode(chunk.value, { stream: true });
      const re = new RegExp(ITEM_RE);
      let m, consumed = 0;
      while ((m = re.exec(buf))) {
        consumed = re.lastIndex;
        const it = parseItem(m[0]);
        if (!it) continue;
        if (it.publishedAt < cutoff) {
          if (++old >= OLD_RUN_TO_STOP) return out;
        } else {
          old = 0;
          out.push(it);
          if (out.length >= limit) return out;
        }
      }
      // keep only the unfinished tail; drop the channel header once the first item is out
      if (consumed) buf = buf.slice(consumed);
      else if (buf.length > 64 && !/<(item|entry)\b/i.test(buf)) buf = buf.slice(-64);
    }
    return out;
  } finally {
    reader.cancel().catch(() => {}); // stop downloading the rest
  }
}

export async function fetchRSS(fetchImpl, sourceKey, feedUrl, cfg, now = Date.now()) {
  const res = await fetchWithTimeout(fetchImpl, feedUrl, { timeoutMs: cfg.fetchTimeoutMs, userAgent: cfg.userAgent });
  const cutoff = now - cfg.rssWindowHours * 3600_000;
  return (await readFeed(res, { cutoff }))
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
