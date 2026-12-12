// Pure scheduling rules, shared by the background worker and the tests. No chrome.* here.

/** Hosted mode polls this often (the server rebuilds hourly). A 304 is ~200 bytes, and opening the popup also checks. */
export const HOSTED_POLL_MINUTES = 60;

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
 * hosted: we haven't checked the server for a full poll interval (a missed alarm, a sleeping laptop).
 * Either way, a digest of another schema is always stale.
 */
export function isStale({ digest, checkedAt = 0, mode, runHour, schema, now = Date.now() }) {
  if (!digest || digest.schema !== schema) return true;
  if (mode === 'hosted') return now - checkedAt >= HOSTED_POLL_MINUTES * 60_000;
  return digest.generatedAt < lastRunAt(runHour, new Date(now));
}
