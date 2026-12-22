// Warns when AI Pulse's manifest.json asks for permissions the last release didn't have.
// New permissions or hosts mean a slower store review, and Chrome disables the extension
// for existing users until they accept the new warning. That should never be a surprise.
//
// usage: node scripts/check-permissions.mjs [base-ref]   (default: the latest v* tag)
// env:   PERMISSIONS_STRICT=true to fail instead of warn
import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';

const MANIFEST = 'extensions/ai-pulse/manifest.json';
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// Releases up to v1.1.0 had the manifest at the repo root.
const manifestAt = (ref) => {
  try { return git('show', `${ref}:${MANIFEST}`); } catch { return git('show', `${ref}:manifest.json`); }
};
const KEYS = ['permissions', 'host_permissions', 'optional_permissions', 'optional_host_permissions'];

export function addedPermissions(base, head) {
  const set = (m) => new Set([
    ...KEYS.flatMap((k) => (m[k] ?? []).map((p) => `${k}: ${p}`)),
    ...(m.content_scripts ?? []).flatMap((c) => (c.matches ?? []).map((p) => `content_scripts: ${p}`)),
  ]);
  const before = set(base);
  // Moving a required permission to optional is a reduction (no install warning), not an addition.
  const wasRequired = (p) => before.has(p.replace(/^optional_(host_)?permissions: /, (_, h) => `${h ?? ''}permissions: `));
  return [...set(head)].filter((p) => !before.has(p) && !(p.startsWith('optional_') && wasRequired(p)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let ref = process.argv[2];
  if (!ref) {
    try { ref = git('describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD^'); } catch { ref = ''; }
  }
  if (!ref) {
    console.log('no previous release tag; skipping the permission diff');
    process.exit(0);
  }
  const added = addedPermissions(
    JSON.parse(manifestAt(ref)),
    JSON.parse(readFileSync(MANIFEST, 'utf8')),
  );
  if (!added.length) {
    console.log(`no new permissions since ${ref}`);
    process.exit(0);
  }
  const strict = process.env.PERMISSIONS_STRICT === 'true';
  for (const p of added) console.log(`::${strict ? 'error' : 'warning'} file=${MANIFEST}::new since ${ref}: ${p}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `### ⚠️ New permissions since ${ref}\nExpect a longer review, and existing users must re-accept before the update runs.\n${added.map((p) => `- \`${p}\``).join('\n')}\n`);
  }
  if (strict) process.exit(1);
}
