import { DEFAULTS, HOSTED_DIGEST_URL } from '../core/config.js';

const $ = (id) => document.getElementById(id);
const form = $('form');

for (let h = 0; h < 24; h++) {
  const label = new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
  $('runHour').append(new Option(label, String(h)));
}

const { settings = {} } = await chrome.storage.local.get('settings');
const s = { ...DEFAULTS, ...settings };
$('geminiApiKey').value = s.geminiApiKey;
$('geminiModel').value = s.geminiModel;
$('runHour').value = String(s.runHour);

// The mode choice only exists once a hosted digest URL is configured in this build.
$('modeSet').hidden = !HOSTED_DIGEST_URL;
const mode = () => (HOSTED_DIGEST_URL ? form.elements.mode.value : 'local');
form.elements.mode.value = HOSTED_DIGEST_URL ? s.mode : 'local';
const syncFields = () => { $('localFields').hidden = mode() !== 'local'; };
form.addEventListener('change', syncFields);
syncFields();

$('toggle').addEventListener('click', () => {
  const i = $('geminiApiKey');
  i.type = i.type === 'password' ? 'text' : 'password';
  $('toggle').textContent = i.type === 'password' ? 'Show' : 'Hide';
});

// Hosts local mode fetches. Optional when they are listed under optional_host_permissions;
// if they are still required, this resolves true without a prompt.
const { host_permissions = [], optional_host_permissions = [] } = chrome.runtime.getManifest();
const LOCAL_ORIGINS = optional_host_permissions.length ? optional_host_permissions : host_permissions;

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const nextMode = mode();
  // permissions.request must run inside the user gesture, so it is the first await.
  if (nextMode === 'local' && !(await chrome.permissions.request({ origins: LOCAL_ORIGINS }))) {
    $('saved').textContent = 'Not saved: running in your browser needs access to the news sites.';
    return;
  }
  const next = {
    ...settings,
    mode: nextMode,
    geminiApiKey: $('geminiApiKey').value.trim(),
    geminiModel: $('geminiModel').value.trim() || DEFAULTS.geminiModel,
    runHour: Number($('runHour').value),
  };
  await chrome.storage.local.set({ settings: next });
  $('saved').textContent = 'Saved. Refreshing digest…';
  const r = await chrome.runtime.sendMessage({ type: 'refresh' });
  $('saved').textContent = r?.ok ? `Saved. Digest ranked by ${r.digest.rankedBy}.` : `Saved, but refresh failed: ${r?.error}`;
});
