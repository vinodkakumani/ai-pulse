import { SOURCES, DIGEST_SCHEMA, DEFAULTS, HOSTED_DIGEST_URL } from '../core/config.js';
import { isSafeHttpUrl } from '../core/http.js';

const $ = (id) => document.getElementById(id);
const tpl = $('card');

const TABS = {
  news: { key: 'items', why: 'Why it matters', empty: 'No news yet. Hit refresh.' },
  papers: { key: 'papers', why: 'Worth reading', empty: 'No papers in this digest yet. Hit refresh to fetch them.' },
};
let activeTab = 'news';
try { activeTab = localStorage.getItem('aipulse.tab') === 'papers' ? 'papers' : 'news'; } catch {}
let lastState = null;

const LINK_LABEL = { hn: 'HN thread', hf: 'HF page' };
const linkLabel = (src) => LINK_LABEL[src] ?? SOURCES[src]?.label ?? 'source';
function linksFor(it) {
  // secondary links: the item's own discussion page plus any other source that covered it
  const out = [];
  if (it.discussUrl && it.discussUrl !== it.url) out.push([linkLabel(it.source), it.discussUrl]);
  for (const a of it.also ?? []) if (a.url && a.url !== it.url) out.push([linkLabel(a.source), a.url]);
  const seen = new Set();
  return out.filter(([, u]) => !seen.has(u) && seen.add(u)).slice(0, 2);
}

const timeAgo = (ms) => {
  const m = Math.round((Date.now() - ms) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
};

const safeHref = (a, url) => (isSafeHttpUrl(url) ? (a.href = url) : a.removeAttribute('href'));

function banner(text, { error = false, link } = {}) {
  const b = $('banner');
  b.replaceChildren(document.createTextNode(text));
  if (link) {
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = link.text;
    a.addEventListener('click', (e) => { e.preventDefault(); link.onClick(); });
    b.append(' ', a);
  }
  b.className = `banner${error ? ' error' : ''}`;
  b.hidden = false;
}

// All feed text goes through textContent — titles from the web are never parsed as HTML.
function render(state) {
  lastState = state;
  const { digest, lastError, settings } = state;
  const list = $('list');
  $('banner').hidden = true;
  $('banner').title = '';

  const hosted = (settings?.mode ?? DEFAULTS.mode) === 'hosted' && !!HOSTED_DIGEST_URL;
  if (!hosted && !settings?.geminiApiKey) {
    banner(HOSTED_DIGEST_URL
      ? 'Heuristic ranking only. Switch to the shared digest, or add a Gemini key, for summaries.'
      : 'Heuristic ranking only. Add a free Gemini key for summaries and smarter picks.', {
      link: { text: 'Settings', onClick: () => chrome.runtime.openOptionsPage() },
    });
  }
  if (lastError && (!digest || lastError.at > digest.generatedAt)) {
    const msg = lastError.message.startsWith('All sources failed')
      ? 'Couldn\'t reach any news source. Check your connection.'
      : /^HTTP \d+ for |^Malformed digest/.test(lastError.message) || lastError.message === 'Failed to fetch'
      ? 'Couldn\'t reach the AI Pulse server. Retrying automatically.'
      : lastError.message.slice(0, 140);
    banner(`Last refresh failed: ${msg}${digest ? ' Showing the previous digest.' : ''}`, { error: true });
    $('banner').title = lastError.message; // full detail on hover
  } else if (digest?.llmError) {
    // llmError names each failed tab ("news: … | papers: …"); the other tab may be fine.
    const both = /^news: .*\| papers: /.test(digest.llmError);
    const what = both ? 'these stories are' : digest.llmError.startsWith('papers: ') ? 'the Papers tab is' : 'the News tab is';
    const next = /API key rejected/.test(digest.llmError) ? ' Check your Gemini key in Settings.' : hosted ? ' The next shared build will try again.' : ' Refresh to try again.';
    banner(`Gemini couldn't rank everything this time, so ${what} sorted by votes and freshness.${next}`, { error: true });
    $('banner').title = digest.llmError; // full detail on hover
  }

  if (!digest) {
    list.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'Fetching today\'s digest…' }));
    $('status').textContent = '';
    return;
  }

  const tab = TABS[activeTab];
  const entries = digest[tab.key] ?? [];
  for (const [name, t] of Object.entries(TABS)) {
    const btn = $(`tab-${name}`);
    btn.setAttribute('aria-selected', String(name === activeTab));
    const n = (digest[t.key] ?? []).length;
    btn.replaceChildren(document.createTextNode(name === 'news' ? 'News' : 'Papers'));
    if (n) btn.append(Object.assign(document.createElement('span'), { className: 'count', textContent: n }));
  }
  if (!entries.length) {
    let msg = tab.empty;
    if (digest.schema !== DIGEST_SCHEMA) {
      // popup files are new but the background worker is still the old version
      msg = 'AI Pulse was just updated. Reload it in chrome://extensions (or restart Chrome), then refresh.';
    } else if (activeTab === 'papers') {
      msg = digest.sourceStatus?.hf?.ok === false
        ? 'Hugging Face Daily Papers is unreachable right now, and no arXiv papers are trending on Hacker News.'
        : 'No papers today: Hugging Face Daily Papers is empty and no arXiv papers are trending on Hacker News.';
    }
    list.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: msg }));
  } else {
    const frag = document.createDocumentFragment();
    entries.forEach((it, i) => {
      const li = tpl.content.firstElementChild.cloneNode(true);
      li.querySelector('.rank').textContent = i + 1;
      li.querySelector('.cat').textContent = it.category ?? '';
      const srcs = [it.source, ...(it.also ?? []).map((a) => a.source)];
      li.querySelector('.src').textContent = [...new Set(srcs)].map((s) => SOURCES[s]?.label ?? s).join(' + ');
      const h = li.querySelector('.headline');
      h.textContent = it.headline || it.title;
      h.title = it.title;
      safeHref(h, it.url);
      li.querySelector('.summary').textContent = it.summary ?? '';
      li.querySelector('.why').textContent = it.why ? `${tab.why}: ${it.why}` : '';
      const extra = (it.also ?? []).map((a) => a.meta).filter((m) => m && m !== it.meta && m !== 'Official blog');
      li.querySelector('.meta').textContent = [it.meta, ...extra, timeAgo(it.publishedAt)].join(' · ');
      const links = li.querySelector('.links');
      for (const [label, url] of linksFor(it)) {
        const a = Object.assign(document.createElement('a'), { textContent: label, target: '_blank', rel: 'noopener noreferrer' });
        safeHref(a, url);
        links.append(a);
      }
      frag.append(li);
    });
    list.replaceChildren(frag);
  }

  const failed = Object.entries(digest.sourceStatus).filter(([, s]) => !s.ok).map(([k]) => SOURCES[k]?.label ?? k);
  $('subtitle').textContent = new Date(digest.generatedAt).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  $('status').textContent =
    `Updated ${timeAgo(digest.generatedAt)} · ${digest.stats.unique} stories scanned · ${digest.rankedBy}` +
    (failed.length ? ` · ${failed.join(', ')} unavailable` : '');
}

async function load() {
  render(await chrome.storage.local.get(['digest', 'lastError', 'settings']));
}

$('refresh').addEventListener('click', async () => {
  const btn = $('refresh');
  btn.classList.add('spinning');
  btn.disabled = true;
  await chrome.runtime.sendMessage({ type: 'refresh' });
  btn.classList.remove('spinning');
  btn.disabled = false;
  load();
});

for (const name of Object.keys(TABS)) {
  $(`tab-${name}`).addEventListener('click', () => {
    activeTab = name;
    try { localStorage.setItem('aipulse.tab', name); } catch {}
    if (lastState) render(lastState);
  });
}

$('settings').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

// Live-update if a background refresh lands while the popup is open.
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c.digest || c.lastError)) load(); });

chrome.runtime.sendMessage({ type: 'seen' });
load();
