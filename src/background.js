import { buildDigest } from './core/pipeline.js';
import { DEFAULTS, DIGEST_SCHEMA } from './core/config.js';

const ALARM = 'daily-digest';
let inFlight = null; // collapse concurrent refreshes (alarm + popup click) into one run

async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...settings };
}

function nextRunAt(hour, now = new Date()) {
  const t = new Date(now);
  t.setHours(hour, 0, 0, 0);
  if (t <= now) t.setDate(t.getDate() + 1);
  return t.getTime();
}

async function schedule() {
  const { runHour } = await getSettings();
  await chrome.alarms.clear(ALARM);
  // Chrome fires a missed alarm once when the browser/computer wakes, so a closed laptop at 8am still gets a digest.
  await chrome.alarms.create(ALARM, { when: nextRunAt(runHour), periodInMinutes: 24 * 60 });
}

function refresh(reason) {
  inFlight ??= (async () => {
    await chrome.action.setBadgeText({ text: '…' });
    try {
      const digest = await buildDigest({ cfg: await getSettings() });
      await chrome.storage.local.set({ digest, lastError: null });
      await chrome.action.setBadgeBackgroundColor({ color: '#E8590C' });
      await chrome.action.setBadgeText({ text: reason === 'popup' ? '' : String(digest.items.length) });
      return { ok: true, digest };
    } catch (e) {
      const lastError = { at: Date.now(), message: String(e.message ?? e) };
      await chrome.storage.local.set({ lastError });
      await chrome.action.setBadgeBackgroundColor({ color: '#C92A2A' });
      await chrome.action.setBadgeText({ text: '!' });
      return { ok: false, error: lastError.message };
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

async function refreshIfStale() {
  const [{ digest }, { runHour }] = await Promise.all([chrome.storage.local.get('digest'), getSettings()]);
  const lastScheduled = nextRunAt(runHour) - 24 * 3600_000;
  // also refresh when an update changed the digest's shape (e.g. v1.1 added papers)
  if (!digest || digest.generatedAt < lastScheduled || digest.schema !== DIGEST_SCHEMA) await refresh('stale');
}

chrome.runtime.onInstalled.addListener(async () => {
  await schedule();
  await refreshIfStale();
});

chrome.runtime.onStartup.addListener(async () => {
  if (!(await chrome.alarms.get(ALARM))) await schedule();
  await refreshIfStale();
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) refresh('alarm');
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    const before = changes.settings.oldValue?.runHour;
    const after = changes.settings.newValue?.runHour;
    if (before !== after) schedule();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'refresh') {
    refresh('popup').then(sendResponse);
    return true; // keep the channel open for the async response
  }
  if (msg?.type === 'seen') {
    chrome.action.setBadgeText({ text: '' });
  }
  return false;
});
