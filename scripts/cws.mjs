// Chrome Web Store release tool. Chrome Web Store API V2, zero dependencies, Node >= 20.
//
//   node scripts/cws.mjs publish <zip> [--version X.Y.Z]   upload + submit (idempotent, safe to re-run)
//   node scripts/cws.mjs status                            print live / submitted versions
//   node scripts/cws.mjs rollout <percent>                 raise the published deploy percentage
//   node scripts/cws.mjs rollback                          republish the previous package to everyone
//   node scripts/cws.mjs cancel                            cancel the submission in review
//
// Auth (first match wins):
//   CWS_ACCESS_TOKEN                                       short-lived token, e.g. from Workload Identity
//                                                          Federation (google-github-actions/auth). Preferred.
//   CWS_CLIENT_ID + CWS_CLIENT_SECRET + CWS_REFRESH_TOKEN  OAuth refresh-token fallback
// Item:  CWS_PUBLISHER_ID, CWS_EXTENSION_ID
// Publish options:
//   CWS_PUBLISH_TYPE       DEFAULT_PUBLISH (live after review) | STAGED_PUBLISH (wait for a manual click)
//   CWS_DEPLOY_PERCENTAGE  1-100 initial rollout. Store only honours it above 10k weekly users.
//   CWS_ON_PENDING         cancel (default: supersede an older version still in review) | fail
//   CWS_BLOCK_ON_WARNINGS  true to fail the publish on any store validation warning
import { readFile, appendFile } from 'node:fs/promises';

const API = process.env.CWS_API_BASE || 'https://chromewebstore.googleapis.com'; // overridden in tests
const TOKEN_URL = process.env.CWS_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const RETRY_DELAY_MS = Number(process.env.CWS_RETRY_DELAY_MS ?? 2000);
const POLL_MS = Number(process.env.CWS_POLL_MS ?? 5000);

const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Compares Chrome extension versions (1-4 dot-separated integers). */
export function cmpVersion(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

const maxVersion = (rev) =>
  (rev?.distributionChannels ?? []).map((c) => c.crxVersion).filter(Boolean).sort(cmpVersion).at(-1);

async function call(url, init, what) {
  for (let attempt = 1; ; attempt++) {
    let res, text;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
      text = await res.text();
    } catch (e) {
      if (attempt < 4) { await sleep(RETRY_DELAY_MS * 2 ** (attempt - 1)); continue; }
      throw new Error(`${what} failed: ${e.message}`);
    }
    // 429 and 5xx are transient on Google APIs; everything else is a real answer.
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await sleep(RETRY_DELAY_MS * 2 ** (attempt - 1));
      continue;
    }
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    if (!res.ok) throw new Error(`${what} failed: HTTP ${res.status} ${typeof body === 'string' ? body : JSON.stringify(body)}`);
    return body;
  }
}

async function accessToken() {
  if (process.env.CWS_ACCESS_TOKEN) return process.env.CWS_ACCESS_TOKEN;
  const body = await call(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env('CWS_CLIENT_ID'),
      client_secret: env('CWS_CLIENT_SECRET'),
      refresh_token: env('CWS_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
  }, 'OAuth token exchange (an invalid_grant here usually means the refresh token expired: see README)');
  return body.access_token;
}

async function client() {
  const item = `publishers/${env('CWS_PUBLISHER_ID')}/items/${env('CWS_EXTENSION_ID')}`;
  const headers = { authorization: `Bearer ${await accessToken()}` };
  const post = (verb, body) => call(`${API}/v2/${item}:${verb}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }, verb);
  const status = () => call(`${API}/v2/${item}:fetchStatus`, { headers }, 'fetchStatus');
  return { item, headers, post, status };
}

async function summary(lines) {
  for (const l of lines) console.log(l);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Chrome Web Store\n${lines.map((l) => `- ${l}`).join('\n')}\n`);
  }
}

function publishOptions() {
  const publishType = process.env.CWS_PUBLISH_TYPE || 'DEFAULT_PUBLISH';
  if (!['DEFAULT_PUBLISH', 'STAGED_PUBLISH'].includes(publishType)) throw new Error(`bad CWS_PUBLISH_TYPE ${publishType}`);
  const body = { publishType };
  const pct = process.env.CWS_DEPLOY_PERCENTAGE;
  if (pct) {
    const n = Number(pct);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error(`bad CWS_DEPLOY_PERCENTAGE ${pct}`);
    if (n < 100) body.deployInfos = [{ deployPercentage: n }];
  }
  if (process.env.CWS_BLOCK_ON_WARNINGS === 'true') body.blockOnWarnings = true;
  return body;
}

export async function publish(zipPath, version) {
  if (!zipPath) throw new Error('usage: cws.mjs publish <zip> [--version X.Y.Z]');
  version ??= JSON.parse(await readFile('extensions/ai-pulse/manifest.json', 'utf8')).version;
  const onPending = process.env.CWS_ON_PENDING || 'cancel';
  const options = publishOptions(); // validate config before touching the store
  const cws = await client();

  // 1. Pre-flight: fail fast with a clear message instead of an opaque upload error,
  //    and make re-runs of the same release a no-op.
  const st = await cws.status();
  if (st.takenDown) throw new Error('item is taken down for a policy violation; fix it in the dashboard first');
  if (st.warned) console.log('::warning::item has an open policy warning in the dashboard');
  const live = maxVersion(st.publishedItemRevisionStatus);
  const sub = st.submittedItemRevisionStatus;
  const subVersion = maxVersion(sub);
  console.log(`live: ${live ?? 'none'} | submitted: ${subVersion ?? 'none'} (${sub?.state ?? '-'}) | this release: ${version}`);

  if (live && cmpVersion(version, live) === 0) {
    await summary([`v${version} is already live. Nothing to do.`]);
    return 'noop';
  }
  if (live && cmpVersion(version, live) < 0) throw new Error(`v${version} is older than the live v${live}`);
  if (subVersion && cmpVersion(version, subVersion) === 0 && ['PENDING_REVIEW', 'STAGED'].includes(sub.state)) {
    await summary([`v${version} is already submitted (${sub.state}). Nothing to do.`]);
    return 'noop';
  }
  if (sub?.state === 'PENDING_REVIEW') {
    if (onPending !== 'cancel') throw new Error(`v${subVersion} is still in review; set CWS_ON_PENDING=cancel to supersede it`);
    console.log(`cancelling the pending review of v${subVersion}; v${version} supersedes it`);
    await cws.post('cancelSubmission');
  }

  // 2. Upload.
  console.log(`uploading ${zipPath} to ${cws.item} …`);
  const up = await call(`${API}/upload/v2/${cws.item}:upload`, {
    method: 'POST',
    headers: { ...cws.headers, 'content-type': 'application/zip' },
    body: await readFile(zipPath),
  }, 'upload');
  let state = up.uploadState;
  for (let i = 0; state === 'IN_PROGRESS' && i < 60; i++) {
    await sleep(POLL_MS);
    state = (await cws.status()).lastAsyncUploadState ?? state;
    console.log(`  upload ${state}`);
  }
  if (state !== 'SUCCEEDED') throw new Error(`upload did not succeed (state: ${state})`);
  if (up.crxVersion && up.crxVersion !== version) throw new Error(`store read v${up.crxVersion} from the zip, expected v${version}`);

  // 3. Submit.
  const pub = await cws.post('publish', options);
  for (const w of pub.warningInfo?.warnings ?? []) console.log(`::warning::${w.reason}: ${w.description}`);
  if (['REJECTED', 'CANCELLED'].includes(pub.state)) throw new Error(`publish ended in ${pub.state}`);
  await summary([
    `Uploaded \`${zipPath}\` (v${version}, previously live: ${live ?? 'none'})`,
    `Publish type: \`${options.publishType}\`${options.deployInfos ? `, initial rollout ${options.deployInfos[0].deployPercentage}%` : ''}`,
    `State: **${pub.state}**`,
  ]);
  return pub.state;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'publish': {
      const i = args.indexOf('--version');
      const version = i >= 0 ? args.splice(i, 2)[1] : undefined;
      return publish(args[0], version);
    }
    case 'status': {
      const st = await (await client()).status();
      return console.log(JSON.stringify(st, null, 2));
    }
    case 'rollout': {
      const n = Number(args[0]);
      if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error('usage: cws.mjs rollout <1-100>');
      const r = await (await client()).post('setPublishedDeployPercentage', { deployPercentage: n });
      return summary([`Published deploy percentage set to ${n}%`, `\`${JSON.stringify(r)}\``]);
    }
    case 'rollback': {
      const r = await (await client()).post('rollback');
      return summary(['Rolled back to the previous package for all users', `\`${JSON.stringify(r)}\``]);
    }
    case 'cancel': {
      await (await client()).post('cancelSubmission');
      return summary(['Cancelled the submission in review']);
    }
    default:
      throw new Error('usage: cws.mjs <publish|status|rollout|rollback|cancel> …');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`::error::${e.message}`);
    process.exit(1);
  });
}
