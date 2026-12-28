/**
 * Správa uživatelských preferencí (vzhled, 4 hlasy s okamžitým přepínáním, sekce s prioritou nemovitostí, ntfy.sh)
 * v localStorage + export settings.json pro GitHub Actions.
 */

const STORAGE_KEY = 'prehled_hn_settings_v1';

export const VOICE_PRESETS = [
  {
    id: 'antonin',
    voice: 'cs-CZ-AntoninNeural',
    rate: '+8%',
    pitch: '+0Hz',
    label: 'Antonín (mužský, svižný)',
    shortLabel: 'Antonín',
    meta: 'Svižné tempo (+8 %), přirozený hlas',
    sampleFile: './assets/sample-antonin.mp3',
  },
  {
    id: 'antonin_hlubsi',
    voice: 'cs-CZ-AntoninNeural',
    rate: '+5%',
    pitch: '-4Hz',
    label: 'Antonín (hlubší, zpravodajský)',
    shortLabel: 'Antonín hlubší',
    meta: 'Zpravodajský hlubší hlas (+5 %, -4 Hz)',
    sampleFile: './assets/sample-antonin_hlubsi.mp3',
  },
  {
    id: 'vlasta',
    voice: 'cs-CZ-VlastaNeural',
    rate: '+8%',
    pitch: '+0Hz',
    label: 'Vlasta (ženský, svižný)',
    shortLabel: 'Vlasta',
    meta: 'Svižné tempo (+8 %), čistý ženský hlas',
    sampleFile: './assets/sample-vlasta.mp3',
  },
  {
    id: 'vlasta_klidna',
    voice: 'cs-CZ-VlastaNeural',
    rate: '+5%',
    pitch: '-3Hz',
    label: 'Vlasta (klidnější, rozhlasový)',
    shortLabel: 'Vlasta klidná',
    meta: 'Klidnější rozhlasový přednes (+5 %, -3 Hz)',
    sampleFile: './assets/sample-vlasta_klidna.mp3',
  },
];

const LEGACY_VOICE_MAP = {
  'cs-CZ-AntoninNeural': 'antonin',
  antonin_standard: 'antonin',
  antonin_fast: 'antonin',
  antonin_news: 'antonin_hlubsi',
  'cs-CZ-VlastaNeural': 'vlasta',
  vlasta_standard: 'vlasta',
  vlasta_fast: 'vlasta',
  vlasta_radio: 'vlasta_klidna',
};

export function getVoicePreset(id) {
  const mapped = LEGACY_VOICE_MAP[id] || id;
  return VOICE_PRESETS.find((v) => v.id === mapped) || VOICE_PRESETS[0];
}

export const DEFAULT_SETTINGS = {
  theme: 'light',
  voice: 'antonin',
  playback_rate: 1.0,
  briefing_length: 'standard',
  ntfy_topic: '',
  retention_days: 14,
  include_markets_in_visual: true,
  include_markets_in_audio: false,
  sections: {
    nemovitosti_stavba: {
      label: 'Nemovitosti a stavba',
      description: 'Hlavní téma: ceny bytů, hypotéky, nájmy, development, stavební náklady a územní plánování',
      visual: true,
      audio: true,
    },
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

export function resolveTheme(themePref) {
  const pref = ['light', 'dark', 'system'].includes(themePref) ? themePref : 'light';
  if (pref === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return pref;
}

export function applyTheme(themePref) {
  const resolved = resolveTheme(themePref);
  document.documentElement.setAttribute('data-theme', resolved);
  const meta = document.getElementById('meta-theme-color');
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? '#0f141b' : '#f8f9fa');
  }
  return resolved;
}

export function loadUserSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return deepClone(DEFAULT_SETTINGS);
    const saved = JSON.parse(raw);

    const merged = {
      ...deepClone(DEFAULT_SETTINGS),
      ...saved,
      theme: ['light', 'dark', 'system'].includes(saved.theme) ? saved.theme : 'light',
      voice: getVoicePreset(saved.voice).id,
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
