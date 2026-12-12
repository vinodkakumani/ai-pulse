import { buildDigest } from './core/pipeline.js';
import { fetchHostedDigest } from './core/hosted.js';
import { DEFAULTS, DIGEST_SCHEMA, HOSTED_DIGEST_URL } from './core/config.js';
import { HOSTED_POLL_MINUTES, nextRunAt, retryDelayMinutes, isStale } from './core/schedule.js';

const TICK = 'tick'; // hosted: periodic poll; local: one-shot at the next run hour, re-armed on fire
const RETRY = 'retry'; // backoff after a failed refresh
const LEGACY_ALARMS = ['daily-digest'];
let inFlight = null; // collapse concurrent refreshes (alarm + popup click) into one run

async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULTS, ...settings };
  if (s.mode === 'hosted' && !HOSTED_DIGEST_URL) s.mode = 'local'; // no server configured in this build
  return s;
}

async function schedule() {
  const { mode, runHour } = await getSettings();
  await Promise.all([TICK, ...LEGACY_ALARMS].map((n) => chrome.alarms.clear(n)));
  // Chrome fires a missed alarm once when the computer wakes, so a closed laptop still catches up.
  if (mode === 'hosted') await chrome.alarms.create(TICK, { delayInMinutes: HOSTED_POLL_MINUTES, periodInMinutes: HOSTED_POLL_MINUTES });
  else await chrome.alarms.create(TICK, { when: nextRunAt(runHour) });
}

async function setBadge(text, color) {
  if (color) await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
}

async function scheduleRetry() {
  const { retryAttempt = 0 } = await chrome.storage.local.get('retryAttempt');
  await chrome.alarms.create(RETRY, { delayInMinutes: retryDelayMinutes(retryAttempt) });
  await chrome.storage.local.set({ retryAttempt: retryAttempt + 1 });
}

async function run(cfg) {
  if (cfg.mode !== 'hosted') return { digest: await buildDigest({ cfg }), changed: true };
  const { digest: prev, etag } = await chrome.storage.local.get(['digest', 'etag']);
  const r = await fetchHostedDigest(fetch, HOSTED_DIGEST_URL, { etag: prev?.schema === DIGEST_SCHEMA ? etag : undefined });
  if (r.notModified) return { digest: prev, changed: false };
  await chrome.storage.local.set({ etag: r.etag });
  return { digest: r.digest, changed: r.digest.generatedAt !== prev?.generatedAt };
}

function refresh(reason) {
  inFlight ??= (async () => {
    const cfg = await getSettings();
    const quiet = cfg.mode === 'hosted' && reason !== 'popup'; // background polls shouldn't flash the badge
    if (!quiet) await chrome.action.setBadgeText({ text: '…' });
    try {
      const { digest, changed } = await run(cfg);
      await chrome.storage.local.set({ ...(changed && { digest }), checkedAt: Date.now(), lastError: null, retryAttempt: 0 });
      await chrome.alarms.clear(RETRY);
      if (changed && reason !== 'popup') await setBadge(String(digest.items.length), '#E8590C');
      else if (!quiet) await setBadge(''); // clear the '…'
      return { ok: true, digest };
    } catch (e) {
      const lastError = { at: Date.now(), message: String(e.message ?? e) };
      await chrome.storage.local.set({ lastError });
      await setBadge('!', '#C92A2A');
      await scheduleRetry(); // offline at wake-up is common; don't wait a whole day to try again
      return { ok: false, error: lastError.message };
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

async function refreshIfStale() {
  const [{ digest, checkedAt }, { mode, runHour }] = await Promise.all([chrome.storage.local.get(['digest', 'checkedAt']), getSettings()]);
  if (isStale({ digest, checkedAt, mode, runHour, schema: DIGEST_SCHEMA })) await refresh('stale');
}

chrome.runtime.onInstalled.addListener(async () => {
  await schedule();
  await refreshIfStale();
});

chrome.runtime.onStartup.addListener(async () => {
  if (!(await chrome.alarms.get(TICK))) await schedule();
  await refreshIfStale();
});

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === TICK) {
    if ((await getSettings()).mode !== 'hosted') await schedule(); // re-arm tomorrow's one-shot first
    refresh('alarm');
  } else if (a.name === RETRY) {
    refresh('retry');
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const [a, b] = [changes.settings.oldValue ?? {}, changes.settings.newValue ?? {}];
  if (a.runHour !== b.runHour || a.mode !== b.mode) schedule();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'refresh') {
    refresh('popup').then(sendResponse);
    return true; // keep the channel open for the async response
  }
  if (msg?.type === 'seen') {
    chrome.action.setBadgeText({ text: '' });
    refreshIfStale(); // popup opened: catch up if an alarm was missed
  }
  return false;
});
