/**
 * Správa uživatelských preferencí v localStorage + export settings.json pro GitHub Actions.
 */

const STORAGE_KEY = 'prehled_hn_settings_v1';

export const DEFAULT_SETTINGS = {
  voice: 'cs-CZ-AntoninNeural',
  playback_rate: 1.0,
  briefing_length: 'standard',
  ntfy_topic: '',
  retention_days: 30,
  include_markets_in_visual: true,
  include_markets_in_audio: false,
  sections: {
    makro_politika: {
      label: 'Makro a politika',
      description: 'Makroekonomie, ČNB, úrokové sazby, daně, rozpočet, EU',
      visual: true,
      audio: true,
    },
    byznys_firmy: {
      label: 'Byznys a firmy',
      description: 'Hlavní zprávy z českého a světového byznysu a firem',
      visual: true,
      audio: true,
    },
    nemovitosti_stavba: {
      label: 'Nemovitosti a stavba',
      description: 'Reality, ceny bytů, hypotéky, nájmy, stavebnictví a development',
      visual: true,
      audio: true,
    },
    investice_trhy: {
      label: 'Investice a trhy',
      description: 'Trendy na trzích, akcie, dluhopisy, strategické dopady',
      visual: true,
      audio: true,
    },
    tech_ai: {
      label: 'Technologie a AI',
      description: 'Technologie a AI s praktickým dopadem na práci a byznys',
      visual: true,
      audio: true,
    },
  },
  market_tickers: [
    { symbol: 'CEZ.PR', name: 'ČEZ', currency: 'CZK' },
    { symbol: 'KOMB.PR', name: 'Komerční banka', currency: 'CZK' },
    { symbol: 'ERBAG.PR', name: 'Erste Group', currency: 'CZK' },
    { symbol: 'MONET.PR', name: 'Moneta', currency: 'CZK' },
    { symbol: 'CZG.PR', name: 'Colt CZ', currency: 'CZK' },
    { symbol: 'CSG.AS', name: 'CSG', currency: 'EUR', fallbacks: ['CSG.PR'] },
  ],
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function loadUserSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return deepClone(DEFAULT_SETTINGS);
    const saved = JSON.parse(raw);

    const merged = {
      ...deepClone(DEFAULT_SETTINGS),
      ...saved,
      sections: deepClone(DEFAULT_SETTINGS.sections),
    };

    if (saved.sections && typeof saved.sections === 'object') {
      for (const key of Object.keys(merged.sections)) {
        if (saved.sections[key]) {
          merged.sections[key] = {
            ...merged.sections[key],
            visual: Boolean(saved.sections[key].visual),
            audio: Boolean(saved.sections[key].audio),
          };
        }
      }
    }
    return merged;
  } catch {
    return deepClone(DEFAULT_SETTINGS);
  }
}

export function saveUserSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch (err) {
    console.warn('Nepodařilo se uložit nastavení do localStorage:', err);
  }
}

export function resetUserSettings() {
  const defaults = deepClone(DEFAULT_SETTINGS);
  saveUserSettings(defaults);
  return defaults;
}

export function serializeSettingsForGitHub(settings) {
  const clean = deepClone(settings);
  return JSON.stringify(clean, null, 2) + '\n';
}

export function downloadSettingsJson(settings) {
  const content = serializeSettingsForGitHub(settings);
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'settings.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
