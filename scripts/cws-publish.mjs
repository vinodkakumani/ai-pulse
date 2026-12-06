// Upload a package to an existing Chrome Web Store item and submit it for review.
// Uses the Chrome Web Store API V2 (V1 was retired on 15 Oct 2026). Zero dependencies.
//
// usage: node scripts/cws-publish.mjs dist/ai-pulse-vX.Y.Z.zip
// env:   CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN, CWS_PUBLISHER_ID, CWS_EXTENSION_ID
//        CWS_PUBLISH_TYPE = DEFAULT_PUBLISH (go live after review) | STAGED_PUBLISH (wait for a manual click)
import { readFile } from 'node:fs/promises';

const API = process.env.CWS_API_BASE || 'https://chromewebstore.googleapis.com'; // override only for tests
const TOKEN_URL = process.env.CWS_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(url, init, what) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) throw new Error(`${what} failed: HTTP ${res.status} ${typeof body === 'string' ? body : JSON.stringify(body)}`);
  return body;
}

async function accessToken() {
  const body = await call(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env('CWS_CLIENT_ID'),
      client_secret: env('CWS_CLIENT_SECRET'),
      refresh_token: env('CWS_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
  }, 'OAuth token exchange');
  return body.access_token;
}

async function main() {
  const zipPath = process.argv[2];
  if (!zipPath) throw new Error('usage: cws-publish.mjs <zip>');
  const publishType = process.env.CWS_PUBLISH_TYPE || 'DEFAULT_PUBLISH';
  if (!['DEFAULT_PUBLISH', 'STAGED_PUBLISH'].includes(publishType)) throw new Error(`bad CWS_PUBLISH_TYPE ${publishType}`);

  const item = `publishers/${env('CWS_PUBLISHER_ID')}/items/${env('CWS_EXTENSION_ID')}`;
  const auth = { authorization: `Bearer ${await accessToken()}` };

  console.log(`Uploading ${zipPath} to ${item} …`);
  const up = await call(`${API}/upload/v2/${item}:upload`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/zip' },
    body: await readFile(zipPath),
  }, 'upload');
  let state = up.uploadState;
  console.log(`upload state: ${state}${up.crxVersion ? ` (version ${up.crxVersion})` : ''}`);

  for (let i = 0; state === 'IN_PROGRESS' && i < 24; i++) {
    await sleep(5000);
    const st = await call(`${API}/v2/${item}:fetchStatus`, { headers: auth }, 'fetchStatus');
    state = st.lastAsyncUploadState ?? state;
    console.log(`  … ${state}`);
  }
  if (state !== 'SUCCEEDED') throw new Error(`upload did not succeed (state: ${state}). Is the manifest version higher than the live one?`);

  const pub = await call(`${API}/v2/${item}:publish`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ publishType }),
  }, 'publish');
  console.log(`publish state: ${pub.state}`);
  if (pub.warningInfo) console.log('warnings:', JSON.stringify(pub.warningInfo));
  if (['REJECTED', 'CANCELLED'].includes(pub.state)) throw new Error(`publish ended in ${pub.state}`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import('node:fs/promises');
    await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `### Chrome Web Store\n- Uploaded \`${zipPath}\`\n- Publish type: \`${publishType}\`\n- State: **${pub.state}**\n`);
  }
}

main().catch((e) => {
  console.error(`::error::${e.message}`);
  process.exit(1);
});
