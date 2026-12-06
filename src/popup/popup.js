import { SOURCES } from '../core/config.js';
import { isSafeHttpUrl } from '../core/http.js';

const $ = (id) => document.getElementById(id);
const tpl = $('card');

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
function render({ digest, lastError, settings }) {
  const list = $('list');
  $('banner').hidden = true;

  if (!settings?.geminiApiKey) {
    banner('Heuristic ranking only. Add a free Gemini key for summaries and smarter picks.', {
      link: { text: 'Add key', onClick: () => chrome.runtime.openOptionsPage() },
    });
  }
  if (lastError && (!digest || lastError.at > digest.generatedAt)) {
    const msg = lastError.message.startsWith('All sources failed')
      ? 'Couldn\'t reach any news source. Check your connection.'
      : lastError.message.slice(0, 140);
    banner(`Last refresh failed: ${msg}${digest ? ' Showing the previous digest.' : ''}`, { error: true });
    $('banner').title = lastError.message; // full detail on hover
  } else if (digest?.llmError) {
    banner(`Gemini failed, showing heuristic ranking: ${digest.llmError.slice(0, 160)}`, { error: true });
  }

  if (!digest) {
    list.replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'Fetching today\'s digest…' }));
    $('status').textContent = '';
    return;
  }

  const frag = document.createDocumentFragment();
  digest.items.forEach((it, i) => {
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
    li.querySelector('.why').textContent = it.why ? `Why it matters: ${it.why}` : '';
    li.querySelector('.meta').textContent = `${it.meta} · ${timeAgo(it.publishedAt)}`;
    const d = li.querySelector('.discuss');
    if (it.discussUrl && it.discussUrl !== it.url) safeHref(d, it.discussUrl);
    else d.hidden = true;
    frag.append(li);
  });
  list.replaceChildren(frag);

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

$('settings').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

// Live-update if a background refresh lands while the popup is open.
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c.digest || c.lastError)) load(); });

chrome.runtime.sendMessage({ type: 'seen' });
load();
