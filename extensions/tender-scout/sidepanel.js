import { generateStructured } from './core/gateway/index.js';
import { TENDER_SCHEMA, TENDER_SYSTEM, tenderSemantics, buildTenderPrompt } from './core/tender/index.js';
import { MODELS, getSettings, saveSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(
  ['page', 'model', 'analyse', 'banner', 'status', 'badge', 'm-ttft', 'm-total', 'm-tokens', 'm-cost', 'result', 'verdict', 'v-label', 'v-score', 'v-conf', 'v-bar', 'f-req-note', 'v-rationale',
    'f-title', 'f-summary', 'f-buyer', 'f-value', 'f-deadline', 'f-type', 'f-location', 'f-ref', 'f-cpv', 'f-elig', 'f-risks', 'log', 'raw', 'copy'].map((id) => [id, $(id)]),
);

// ---------- page extraction (runs inside the tab) ----------
function extractPage() {
  const root = document.querySelector('main, [role="main"], article, #content, #main-content') ?? document.body;
  const text = (root.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { url: location.href, title: document.title, text };
}

const REOPEN = "Tender Scout can't read this tab. Chrome only lets it read the tab you opened it on, and that access ends when the page changes. Close this panel, then click the Tender Scout icon while the notice is open and press Analyse again.";

async function readActiveTab() {
  // ?tab=<id> pins a tab when the panel is opened as a page (tests and the demo recorder).
  const pinned = Number(new URLSearchParams(location.search).get('tab'));
  const [tab] = pinned ? [await chrome.tabs.get(pinned)] : await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('No active tab.');
  const run = () => chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPage }).then(([r]) => r.result);
  try {
    return await run();
  } catch {
    // Not a built-in tender site and activeTab has lapsed (e.g. the panel was opened on another tab).
    // Without the "tabs" permission we can't see this tab's URL, so ask once for https pages in general;
    // the Analyse click is the user gesture Chrome needs for the prompt.
    const granted = await chrome.permissions.request({ origins: ['https://*/*'] });
    if (!granted) throw new Error(REOPEN);
    try {
      return await run();
    } catch {
      throw new Error(`${REOPEN} If it still fails, this page can't be read (Chrome pages and PDFs can't): open the notice's web page instead.`);
    }
  }
}

// ---------- rendering ----------
const fmtMoney = (v) => {
  if (!v || v.amount == null) return '';
  const s = v.currency ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: v.currency, maximumFractionDigits: 0 }).format(v.amount) : String(v.amount);
  return v.basis && v.basis !== 'unknown' ? `${s} (${v.basis.replace('_', ' ')})` : s;
};
const fmtDate = (d) => {
  if (!d) return '';
  const days = Math.round((Date.parse(d) - Date.parse(today())) / 86400000);
  return Number.isNaN(days) ? d : `${d} (${days >= 0 ? `in ${days} days` : `${-days} days ago`})`;
};
const today = () => new Date().toISOString().slice(0, 10);
const setText = (el, t) => { if (el.textContent !== (t ?? '')) el.textContent = t ?? ''; };
function setList(el, items = []) {
  const clean = items.filter((x) => typeof x === 'string' && x);
  if (el.childElementCount === clean.length && [...el.children].every((li, i) => li.textContent === clean[i])) return;
  el.replaceChildren(...clean.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
}

function render(d = {}) {
  const fit = d.fit ?? {};
  els.verdict.dataset.v = fit.verdict ?? '';
  setText(els['v-label'], fit.verdict ?? (d.is_tender === false ? 'not a tender' : 'analysing…'));
  setText(els['v-score'], Number.isInteger(fit.score) ? `${fit.score}/100` : '');
  els['v-bar'].style.width = `${Math.max(0, Math.min(100, fit.score ?? 0))}%`;
  setText(els['v-rationale'], fit.rationale);
  setText(els['f-title'], d.title);
  setText(els['f-summary'], d.summary);
  setText(els['f-buyer'], d.buyer ? [d.buyer.name, d.buyer.country].filter(Boolean).join(' · ') : '');
  setText(els['f-value'], fmtMoney(d.value));
  setText(els['f-deadline'], fmtDate(d.deadline));
  setText(els['f-type'], d.notice_type?.replaceAll('_', ' '));
  setText(els['f-location'], d.location);
  setText(els['f-ref'], d.reference);
  setText(els['f-cpv'], Array.isArray(d.cpv_codes) ? d.cpv_codes.join(', ') : '');
  setList(els['f-elig'], d.eligibility);
  const note = d.requirements_source === 'in_documents' ? 'Pass/fail requirements are in the tender documents, not on this page. Check them before you commit to bid.'
    : d.requirements_source === 'none_stated' ? 'No pass/fail requirements are stated on this page. Confirm in the tender documents.' : '';
  els['f-req-note'].hidden = !note;
  setText(els['f-req-note'], note);
  els['f-elig'].hidden = !!note;
  setText(els['v-conf'], fit.confidence);
  setList(els['f-risks'], fit.risks);
}

function banner(msg, error = false) {
  els.banner.hidden = !msg;
  els.banner.className = `banner${error ? ' error' : ''}`;
  els.banner.textContent = msg ?? '';
}

function setBadge(text, cls) {
  els.status.hidden = false;
  els.badge.className = `badge ${cls}`;
  els.badge.textContent = text;
}

function showMetrics(r) {
  setText(els['m-ttft'], r.ttftMs != null ? `TTFT ${r.ttftMs} ms` : '');
  setText(els['m-total'], `total ${(r.latencyMs / 1000).toFixed(1)} s`);
  setText(els['m-tokens'], `${r.usage.input.toLocaleString()} in / ${r.usage.output.toLocaleString()} out`);
  setText(els['m-cost'], r.costUsd != null ? `$${r.costUsd.toFixed(5)}` : '');
}

function showLog(r) {
  els.log.replaceChildren(...r.attempts.map((a) => {
    const li = document.createElement('li');
    li.textContent = a.errors.length ? `Attempt ${a.attempt} (${a.ms} ms): invalid. ${a.errors.join('; ')}` : `Attempt ${a.attempt} (${a.ms} ms): valid`;
    if (a.errors.length) li.className = 'err';
    return li;
  }));
  els.raw.textContent = r.data !== undefined ? JSON.stringify(r.data, null, 2) : r.text;
}

// ---------- main flow ----------
let controller = null;

async function analyse() {
  controller?.abort();
  controller = new AbortController();
  const s = await getSettings();
  const model = MODELS.find((m) => m.id === s.model) ?? MODELS[0];
  const apiKey = s[model.key];
  if (!apiKey) return banner(`Add your ${{ geminiApiKey: 'Gemini', anthropicApiKey: 'Anthropic', deepseekApiKey: 'DeepSeek', fireworksApiKey: 'Fireworks' }[model.key]} API key in Settings (⚙) first.`, true);

  els.analyse.disabled = true;
  banner(null);
  try {
    const page = await readActiveTab();
    setText(els.page, page.title || page.url);
    if (page.text.length < 200) throw new Error('This page has almost no text. Open the full notice page.');
    els.result.hidden = false;
    render({});
    setBadge('streaming', 'live');
    for (const k of ['m-ttft', 'm-total', 'm-tokens', 'm-cost']) setText(els[k], '');

    let frame = 0;
    let latest;
    const t = today();
    const r = await generateStructured({
      fetch: fetch.bind(globalThis),
      model: model.id,
      apiKey,
      system: TENDER_SYSTEM,
      prompt: buildTenderPrompt({ ...page, profile: s.profile, today: t }),
      schema: TENDER_SCHEMA,
      semantic: (d) => tenderSemantics(d, { today: t }),
      signal: controller.signal,
      onDelta: ({ attempt, partial }) => {
        latest = partial;
        if (attempt > 1) setBadge('retrying with validation errors', 'live');
        frame ||= requestAnimationFrame(() => { frame = 0; if (latest && typeof latest === 'object') render(latest); });
      },
    });
    cancelAnimationFrame(frame);
    if (r.data) render(r.data);
    if (r.ok) setBadge(r.retried ? 'valid · fixed on retry' : 'valid JSON · schema ✓', r.retried ? 'fixed' : 'ok');
    else setBadge('invalid after retry', 'bad');
    showMetrics(r);
    showLog(r);
    await chrome.storage.session.set({ [`last:${page.url}`]: { data: r.data, at: Date.now() } }).catch(() => {});
  } catch (e) {
    if (e.name !== 'AbortError') {
      banner(String(e.message ?? e), true);
      if (!els.status.hidden && els.badge.classList.contains('live')) setBadge('error', 'bad');
    }
  } finally {
    els.analyse.disabled = false;
  }
}

async function init() {
  const s = await getSettings();
  els.model.replaceChildren(...MODELS.map((m) => Object.assign(document.createElement('option'), { value: m.id, textContent: m.label, selected: m.id === s.model })));
  els.model.addEventListener('change', () => saveSettings({ model: els.model.value }));
  els.analyse.addEventListener('click', analyse);
  els.copy.addEventListener('click', () => navigator.clipboard.writeText(els.raw.textContent));
  if (!s.geminiApiKey && !s.anthropicApiKey && !s.deepseekApiKey && !s.fireworksApiKey) banner('Welcome. Add an API key and your company profile in Settings (⚙), then open a tender notice and click Analyse.');
}

init();
