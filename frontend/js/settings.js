/**
 * Správa uživatelských preferencí (vzhled, 6 variant hlasů edge-tts, sekce, ntfy.sh)
 * v localStorage + export settings.json pro GitHub Actions.
 */

const STORAGE_KEY = 'prehled_hn_settings_v1';

export const VOICE_PRESETS = [
  {
    id: 'antonin_standard',
    voice: 'cs-CZ-AntoninNeural',
    rate: '+0%',
    pitch: '+0Hz',
    label: 'Antonín (mužský, standardní)',
    shortLabel: 'Antonín · standardní',
    meta: 'Přirozený neutrální přednes',
    sampleFile: './assets/sample-antonin-standard.mp3',
  },
  {
    id: 'antonin_news',
    voice: 'cs-CZ-AntoninNeural',
    rate: '-5%',
    pitch: '-4Hz',
    label: 'Antonín (hlubší, zpravodajský)',
    shortLabel: 'Antonín · zpravodajský',
    meta: 'Klidnější tempo (-5 %), hlubší hlas (-4 Hz)',
    sampleFile: './assets/sample-antonin-news.mp3',
  },
  {
    id: 'antonin_fast',
    voice: 'cs-CZ-AntoninNeural',
    rate: '+10%',
    pitch: '+0Hz',
    label: 'Antonín (svižný)',
    shortLabel: 'Antonín · svižný',
    meta: 'Rychlejší dynamické čtení (+10 %)',
    sampleFile: './assets/sample-antonin-fast.mp3',
  },
  {
    id: 'vlasta_standard',
    voice: 'cs-CZ-VlastaNeural',
    rate: '+0%',
    pitch: '+0Hz',
    label: 'Vlasta (ženský, standardní)',
    shortLabel: 'Vlasta · standardní',
    meta: 'Přirozený neutrální přednes',
    sampleFile: './assets/sample-vlasta-standard.mp3',
  },
  {
    id: 'vlasta_radio',
    voice: 'cs-CZ-VlastaNeural',
    rate: '-5%',
    pitch: '-3Hz',
    label: 'Vlasta (klidnější, rozhlasový)',
    shortLabel: 'Vlasta · rozhlasový',
    meta: 'Klidnější rozhlasové tempo (-5 %, -3 Hz)',
    sampleFile: './assets/sample-vlasta-radio.mp3',
  },
  {
    id: 'vlasta_fast',
    voice: 'cs-CZ-VlastaNeural',
    rate: '+10%',
    pitch: '+0Hz',
    label: 'Vlasta (svižný)',
    shortLabel: 'Vlasta · svižný',
    meta: 'Rychlejší dynamické čtení (+10 %)',
    sampleFile: './assets/sample-vlasta-fast.mp3',
  },
];

const LEGACY_VOICE_MAP = {
  'cs-CZ-AntoninNeural': 'antonin_standard',
  'cs-CZ-VlastaNeural': 'vlasta_standard',
};

export function getVoicePreset(id) {
  const mapped = LEGACY_VOICE_MAP[id] || id;
  return VOICE_PRESETS.find((v) => v.id === mapped) || VOICE_PRESETS[0];
}

export const DEFAULT_SETTINGS = {
  theme: 'light',
  voice: 'antonin_standard',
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

export function applyTheme(themePref) {
  const pref = ['light', 'dark', 'system'].includes(themePref) ? themePref : 'light';
  const resolved =
    pref === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : pref;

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
