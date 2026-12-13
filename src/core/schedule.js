// Pure scheduling rules, shared by the background worker and the tests. No chrome.* here.

/**
 * The server builds at these UTC times (keep in sync with worker/wrangler.jsonc; a test checks).
 * Hosted clients check once shortly after each build instead of polling on an interval:
 * 2 requests a day per install, and opening the popup catches up after a missed check.
 */
export const BUILD_TIMES_UTC = Object.freeze([[0, 30], [12, 30]]); // 06:00 and 18:00 IST
const CHECK_DELAY_MS = 5 * 60_000; // give the build time to finish

function slotsAround(now) {
  const d = new Date(now);
  const out = [];
  for (const dayOffset of [-1, 0, 1]) {
    for (const [h, m] of BUILD_TIMES_UTC) {
      out.push(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + dayOffset, h, m) + CHECK_DELAY_MS);
    }
  }
  return out.sort((a, b) => a - b);
}

/** When a hosted client should next check: just after the next build, plus jitter so installs don't stampede. */
export function nextHostedCheckAt(now = Date.now(), jitterMs = 0) {
  return slotsAround(now).find((t) => t > now) + jitterMs;
}

/** The most recent post-build check time at or before `now`. */
export function lastHostedCheckAt(now = Date.now()) {
  return slotsAround(now).filter((t) => t <= now).at(-1);
}

/** Retry delays after a failed refresh (minutes): fast first, then back off. */
const RETRY_MINUTES = [1, 5, 15, 60];
export const retryDelayMinutes = (attempt) => RETRY_MINUTES[Math.min(Math.max(attempt, 0), RETRY_MINUTES.length - 1)];

/**
 * Next local wall-clock `hour:00` strictly after `now`. Computed fresh for every run (a one-shot alarm
 * re-armed after each fire) instead of a 1440-minute period, which drifts an hour across DST changes.
 */
export function nextRunAt(hour, now = new Date()) {
  const t = new Date(now);
  t.setHours(hour, 0, 0, 0);
  if (t <= now) t.setDate(t.getDate() + 1);
  return t.getTime();
}

/** Previous scheduled run at or before `now` (local time, DST-correct). */
export function lastRunAt(hour, now = new Date()) {
  const t = new Date(now);
  t.setHours(hour, 0, 0, 0);
  if (t > now) t.setDate(t.getDate() - 1);
  return t.getTime();
}

/**
 * Should we refresh now? local: the digest predates the last scheduled run.
 * hosted: we haven't checked the server since the last build (a missed alarm, a sleeping laptop).
 * Either way, a digest of another schema is always stale.
 */
export function isStale({ digest, checkedAt = 0, mode, runHour, schema, now = Date.now() }) {
  if (!digest || digest.schema !== schema) return true;
  if (mode === 'hosted') return checkedAt < lastHostedCheckAt(now);
  return digest.generatedAt < lastRunAt(runHour, new Date(now));
}
