// Chrome Web Store client against an in-process fake of the V2 API.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let server, store, calls, zip, cws;

const channel = (v) => (v ? { distributionChannels: [{ crxVersion: v, deployPercentage: 100 }] } : undefined);

before(async () => {
  server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const verb = req.url.split(':').at(-1);
    calls.push({ verb, auth: req.headers.authorization, body });
    if (store.fail?.[verb]) {
      const status = store.fail[verb].shift();
      if (status) { res.writeHead(status); return res.end('{}'); }
    }
    const send = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    switch (verb) {
      case 'fetchStatus':
        return send({
          publishedItemRevisionStatus: store.live && { state: 'PUBLISHED', ...channel(store.live) },
          submittedItemRevisionStatus: store.sub && { state: store.subState, ...channel(store.sub) },
          lastAsyncUploadState: store.asyncState,
          takenDown: store.takenDown,
        });
      case 'upload':
        return send({ uploadState: store.uploadState ?? 'SUCCEEDED', crxVersion: store.uploadState === 'IN_PROGRESS' ? undefined : '1.2.0' });
      case 'cancelSubmission':
        store.sub = undefined;
        return send({});
      case 'publish':
        return send({ state: 'PENDING_REVIEW' });
      default:
        res.writeHead(404); res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  Object.assign(process.env, {
    CWS_API_BASE: `http://127.0.0.1:${server.address().port}`,
    CWS_ACCESS_TOKEN: 'tok',
    CWS_PUBLISHER_ID: 'pub',
    CWS_EXTENSION_ID: 'ext',
    CWS_RETRY_DELAY_MS: '1',
    CWS_POLL_MS: '1',
  });
  zip = join(await mkdtemp(join(tmpdir(), 'cws-')), 'a.zip');
  await writeFile(zip, 'PK');
  cws = await import('../scripts/cws.mjs');
});
after(() => server.close());
beforeEach(() => {
  store = { live: '1.1.0' };
  calls = [];
  delete process.env.CWS_ON_PENDING;
  delete process.env.CWS_DEPLOY_PERCENTAGE;
});
const verbs = () => calls.map((c) => c.verb);

test('cmpVersion orders Chrome versions numerically', () => {
  assert.equal(cws.cmpVersion('1.10.0', '1.9.9'), 1);
  assert.equal(cws.cmpVersion('1.2', '1.2.0.0'), 0);
  assert.equal(cws.cmpVersion('1.2.0', '1.2.0.1'), -1);
});

test('happy path: status, upload, publish with bearer token', async () => {
  assert.equal(await cws.publish(zip, '1.2.0'), 'PENDING_REVIEW');
  assert.deepEqual(verbs(), ['fetchStatus', 'upload', 'publish']);
  assert.ok(calls.every((c) => c.auth === 'Bearer tok'));
  assert.deepEqual(JSON.parse(calls[2].body), { publishType: 'DEFAULT_PUBLISH' });
});

test('re-running a release that is already live or submitted is a no-op', async () => {
  store.live = '1.2.0';
  assert.equal(await cws.publish(zip, '1.2.0'), 'noop');
  store = { live: '1.1.0', sub: '1.2.0', subState: 'PENDING_REVIEW' };
  assert.equal(await cws.publish(zip, '1.2.0'), 'noop');
  assert.deepEqual(verbs(), ['fetchStatus', 'fetchStatus']);
});

test('refuses to publish a version older than the live one', async () => {
  store.live = '1.3.0';
  await assert.rejects(cws.publish(zip, '1.2.0'), /older than the live/);
});

test('supersedes an older version stuck in review, or fails if told to', async () => {
  store.sub = '1.1.5'; store.subState = 'PENDING_REVIEW';
  await cws.publish(zip, '1.2.0');
  assert.deepEqual(verbs(), ['fetchStatus', 'cancelSubmission', 'upload', 'publish']);

  store.sub = '1.1.5'; process.env.CWS_ON_PENDING = 'fail'; calls = [];
  await assert.rejects(cws.publish(zip, '1.2.0'), /still in review/);
  assert.deepEqual(verbs(), ['fetchStatus']);
});

test('polls an async upload and retries transient 5xx/429', async () => {
  store.uploadState = 'IN_PROGRESS'; store.asyncState = 'SUCCEEDED';
  store.fail = { publish: [503, 429] };
  assert.equal(await cws.publish(zip, '1.2.0'), 'PENDING_REVIEW');
  assert.deepEqual(verbs(), ['fetchStatus', 'upload', 'fetchStatus', 'publish', 'publish', 'publish']);
});

test('fails on a failed upload or a version mismatch', async () => {
  store.uploadState = 'FAILED';
  await assert.rejects(cws.publish(zip, '1.2.0'), /state: FAILED/);
  store.uploadState = 'SUCCEEDED';
  await assert.rejects(cws.publish(zip, '1.2.1'), /store read v1.2.0/);
});

test('sends a partial rollout only below 100% and validates it before any call', async () => {
  process.env.CWS_DEPLOY_PERCENTAGE = '10';
  await cws.publish(zip, '1.2.0');
  assert.deepEqual(JSON.parse(calls.at(-1).body).deployInfos, [{ deployPercentage: 10 }]);
  process.env.CWS_DEPLOY_PERCENTAGE = '0'; calls = [];
  await assert.rejects(cws.publish(zip, '1.2.0'), /bad CWS_DEPLOY_PERCENTAGE/);
  assert.equal(calls.length, 0);
});

test('refuses a taken-down item', async () => {
  store.takenDown = true;
  await assert.rejects(cws.publish(zip, '1.2.0'), /taken down/);
});

test('addedPermissions: required -> optional is not an addition', async () => {
  const { addedPermissions } = await import('../scripts/check-permissions.mjs');
  const base = { permissions: ['storage', 'tabs'], host_permissions: ['https://a.com/*'] };
  assert.deepEqual(addedPermissions(base, { permissions: ['storage'], optional_permissions: ['tabs'], optional_host_permissions: ['https://a.com/*'] }), []);
  assert.deepEqual(addedPermissions(base, { permissions: ['storage', 'tabs'], optional_host_permissions: ['https://new.com/*'] }), ['optional_host_permissions: https://new.com/*']);
});

test('addedPermissions reports only new permissions and hosts', async () => {
  const { addedPermissions } = await import('../scripts/check-permissions.mjs');
  const base = { permissions: ['storage'], host_permissions: ['https://a.com/*'] };
  assert.deepEqual(addedPermissions(base, { permissions: ['storage'], host_permissions: [] }), []);
  assert.deepEqual(
    addedPermissions(base, { permissions: ['storage', 'tabs'], host_permissions: ['https://b.com/*'], content_scripts: [{ matches: ['<all_urls>'] }] }),
    ['permissions: tabs', 'host_permissions: https://b.com/*', 'content_scripts: <all_urls>'],
  );
});
