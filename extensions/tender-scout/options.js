import { MODELS, getSettings, saveSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
const s = await getSettings();
$('model').replaceChildren(...MODELS.map((m) => Object.assign(document.createElement('option'), { value: m.id, textContent: m.label, selected: m.id === s.model })));
$('gemini').value = s.geminiApiKey;
$('anthropic').value = s.anthropicApiKey;
$('deepseek').value = s.deepseekApiKey;
$('fireworks').value = s.fireworksApiKey;
$('profile').value = s.profile;
$('save').addEventListener('click', async () => {
  await saveSettings({ model: $('model').value, geminiApiKey: $('gemini').value.trim(), anthropicApiKey: $('anthropic').value.trim(), deepseekApiKey: $('deepseek').value.trim(), fireworksApiKey: $('fireworks').value.trim(), profile: $('profile').value.trim() });
  $('saved').hidden = false;
  setTimeout(() => ($('saved').hidden = true), 1500);
});
