import { DEFAULTS } from '../core/config.js';

const $ = (id) => document.getElementById(id);

for (let h = 0; h < 24; h++) {
  const label = new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
  $('runHour').append(new Option(label, String(h)));
}

const { settings = {} } = await chrome.storage.local.get('settings');
const s = { ...DEFAULTS, ...settings };
$('geminiApiKey').value = s.geminiApiKey;
$('geminiModel').value = s.geminiModel;
$('runHour').value = String(s.runHour);

$('toggle').addEventListener('click', () => {
  const i = $('geminiApiKey');
  i.type = i.type === 'password' ? 'text' : 'password';
  $('toggle').textContent = i.type === 'password' ? 'Show' : 'Hide';
});

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const next = {
    ...settings,
    geminiApiKey: $('geminiApiKey').value.trim(),
    geminiModel: $('geminiModel').value.trim() || DEFAULTS.geminiModel,
    runHour: Number($('runHour').value),
  };
  await chrome.storage.local.set({ settings: next });
  $('saved').textContent = 'Saved. Refreshing digest…';
  const r = await chrome.runtime.sendMessage({ type: 'refresh' });
  $('saved').textContent = r?.ok ? `Saved. Digest ranked by ${r.digest.rankedBy}.` : `Saved, but refresh failed: ${r?.error}`;
});
