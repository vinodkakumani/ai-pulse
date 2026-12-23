import { DEFAULT_PROFILE } from './core/tender/index.js';

export const MODELS = [
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', key: 'geminiApiKey' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', key: 'geminiApiKey' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', key: 'anthropicApiKey' },
  { id: 'deepseek-flash', label: 'DeepSeek Flash (V4.1)', key: 'deepseekApiKey' },
  { id: 'accounts/fireworks/models/deepseek-v4p1-flash', label: 'DeepSeek V4.1 Flash on Fireworks', key: 'fireworksApiKey' },
];

export const DEFAULTS = { model: 'gemini-3.8-flash', geminiApiKey: '', anthropicApiKey: '', deepseekApiKey: '', fireworksApiKey: '', profile: DEFAULT_PROFILE };

export async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...settings };
}

export async function saveSettings(patch) {
  const s = await getSettings();
  await chrome.storage.local.set({ settings: { ...s, ...patch } });
}
