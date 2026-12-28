/**
 * Správa uživatelských preferencí:
 * - Světlý / Tmavý / Podle systému
 * - Pouze 2 varianty hlasu Antonín (okamžité přepínání za běhu)
 * - Procentuální priority témat (posuvníky se součtem vždy 100 %, 0 % = vypnuto)
 * - Export settings.json a sdílení konfigurace odkazem pro rodinu
 */

const STORAGE_KEY = 'prehled_hn_settings_v1';

export const TOPIC_ORDER = [
  'nemovitosti_stavba',
  'makro_politika',
  'byznys_firmy',
  'investice_trhy',
  'tech_ai',
];

export const TOPIC_META = {
  nemovitosti_stavba: {
    label: 'Nemovitosti a stavba',
    description: 'Ceny bytů, hypotéky, nájmy, development, stavební náklady a územní plánování',
  },
  makro_politika: {
    label: 'Makro a politika',
    description: 'Makroekonomie, ČNB, úrokové sazby, daně, rozpočet, EU',
  },
  byznys_firmy: {
    label: 'Byznys a firmy',
    description: 'Hlavní zprávy z českého a světového byznysu a firem',
  },
  investice_trhy: {
    label: 'Investice a trhy',
    description: 'Trendy na trzích, akcie, dluhopisy, strategické dopady',
  },
  tech_ai: {
    label: 'Technologie a AI',
    description: 'Technologie a AI s praktickým dopadem na práci a byznys',
  },
};

export const DEFAULT_TOPIC_WEIGHTS = {
  nemovitosti_stavba: 35,
  makro_politika: 20,
  byznys_firmy: 20,
  investice_trhy: 15,
  tech_ai: 10,
};

// Pouze varianty hlasu Antonín (Vlasta byla odebrána)
export const VOICE_PRESETS = [
  {
    id: 'antonin',
    voice: 'cs-CZ-AntoninNeural',
    rate: '+8%',
    pitch: '+0Hz',
    label: 'Antonín (mužský, svižný)',
    shortLabel: 'Antonín svižný',
    meta: 'Svižné tempo (+8 %), přirozený přednes',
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
];

const LEGACY_VOICE_MAP = {
  'cs-CZ-AntoninNeural': 'antonin',
  antonin_standard: 'antonin',
  antonin_fast: 'antonin',
  antonin_news: 'antonin_hlubsi',
  'cs-CZ-VlastaNeural': 'antonin',
  vlasta: 'antonin',
  vlasta_klidna: 'antonin_hlubsi',
  vlasta_standard: 'antonin',
  vlasta_radio: 'antonin_hlubsi',
  vlasta_fast: 'antonin',
};

export function getVoicePreset(id) {
  const mapped = LEGACY_VOICE_MAP[id] || id;
  return VOICE_PRESETS.find((v) => v.id === mapped) || VOICE_PRESETS[0];
}

export function normalizeTopicWeights(rawWeights) {
  const vals = {};
  for (const key of TOPIC_ORDER) {
    const raw = rawWeights && key in rawWeights ? Number(rawWeights[key]) : DEFAULT_TOPIC_WEIGHTS[key];
    vals[key] = Number.isFinite(raw) ? Math.max(0, raw) : DEFAULT_TOPIC_WEIGHTS[key];
  }

  const total = Object.values(vals).reduce((acc, v) => acc + v, 0);
  if (total <= 0) {
    return { ...DEFAULT_TOPIC_WEIGHTS };
  }

  const exact = {};
  const floored = {};
  let sumFloor = 0;
  for (const key of TOPIC_ORDER) {
    exact[key] = (vals[key] / total) * 100;
    floored[key] = Math.floor(exact[key]);
    sumFloor += floored[key];
  }

  const remainder = 100 - sumFloor;
  const sortedByFrac = [...TOPIC_ORDER].sort(
    (a, b) => exact[b] - floored[b] - (exact[a] - floored[a])
  );
  for (let i = 0; i < remainder; i += 1) {
    floored[sortedByFrac[i]] += 1;
  }
  return floored;
}

/**
 * Při změně jednoho posuvníku přepočítá ostatní témata tak, aby celkový součet zůstal přesně 100 %.
 */
export function rebalanceTopicWeights(currentWeights, changedKey, rawNewValue) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(rawNewValue) || 0)));
  const others = TOPIC_ORDER.filter((k) => k !== changedKey);
  const remaining = 100 - clamped;

  const result = { [changedKey]: clamped };
  if (remaining <= 0) {
    for (const k of others) result[k] = 0;
    return result;
  }

  const otherCurrentSum = others.reduce((acc, k) => acc + Math.max(0, Number(currentWeights[k]) || 0), 0);
  const exact = {};
  const floored = {};
  let sumFloor = 0;

  for (const k of others) {
    const base = otherCurrentSum > 0 ? Math.max(0, Number(currentWeights[k]) || 0) / otherCurrentSum : 1 / others.length;
    exact[k] = base * remaining;
    floored[k] = Math.floor(exact[k]);
    sumFloor += floored[k];
  }

  const diff = remaining - sumFloor;
  const byFrac = [...others].sort((a, b) => exact[b] - floored[b] - (exact[a] - floored[a]));
  for (let i = 0; i < diff; i += 1) {
    floored[byFrac[i]] += 1;
  }

  for (const k of others) {
    result[k] = floored[k];
  }
  return result;
}

export const DEFAULT_SETTINGS = {
  theme: 'light',
  voice: 'antonin',
  playback_rate: 1.0,
  briefing_length: 'standard',
  retention_days: 5,
  include_markets_in_visual: true,
  include_markets_in_audio: false,
  vapid_public_key_manual: '',
  topic_weights: { ...DEFAULT_TOPIC_WEIGHTS },
  breaking_alerts: {
    enabled: false,
    fx_threshold_pct: 1.8,
    stock_threshold_pct: 5.0,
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

function migrateLegacySectionsToWeights(saved) {
  if (saved.topic_weights && typeof saved.topic_weights === 'object') {
    return normalizeTopicWeights(saved.topic_weights);
  }
  if (saved.sections && typeof saved.sections === 'object') {
    const derived = {};
    for (const key of TOPIC_ORDER) {
      const sec = saved.sections[key];
      const enabled = sec ? Boolean(sec.visual || sec.audio) : true;
      derived[key] = enabled ? DEFAULT_TOPIC_WEIGHTS[key] : 0;
    }
    return normalizeTopicWeights(derived);
  }
  return { ...DEFAULT_TOPIC_WEIGHTS };
}

export function loadUserSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return deepClone(DEFAULT_SETTINGS);
    const saved = JSON.parse(raw);

    return {
      ...deepClone(DEFAULT_SETTINGS),
      ...saved,
      theme: ['light', 'dark', 'system'].includes(saved.theme) ? saved.theme : 'light',
      voice: getVoicePreset(saved.voice).id,
      retention_days: 5,
      topic_weights: migrateLegacySectionsToWeights(saved),
      vapid_public_key_manual:
        typeof saved.vapid_public_key_manual === 'string' ? saved.vapid_public_key_manual.trim() : '',
    };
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
  const payload = {
    theme: settings.theme,
    voice: getVoicePreset(settings.voice).id,
    playback_rate: Number(settings.playback_rate) || 1.0,
    briefing_length: settings.briefing_length || 'standard',
    retention_days: 5,
    include_markets_in_visual: Boolean(settings.include_markets_in_visual),
    include_markets_in_audio: false,
    topic_weights: normalizeTopicWeights(settings.topic_weights),
    breaking_alerts: settings.breaking_alerts || DEFAULT_SETTINGS.breaking_alerts,
    market_tickers: settings.market_tickers || DEFAULT_SETTINGS.market_tickers,
  };
  return JSON.stringify(payload, null, 2) + '\n';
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

export function buildShareConfigUrl(settings) {
  const compact = {
    t: settings.theme,
    v: getVoicePreset(settings.voice).id,
    r: Number(settings.playback_rate) || 1.0,
    l: settings.briefing_length || 'standard',
    m: settings.include_markets_in_visual ? 1 : 0,
    w: TOPIC_ORDER.map((k) => Number(settings.topic_weights?.[k] ?? DEFAULT_TOPIC_WEIGHTS[k])),
  };
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(compact))));
  const base = window.location.origin + window.location.pathname;
  return `${base}?cfg=${encodeURIComponent(encoded)}`;
}

export function importShareConfigFromUrl(currentSettings) {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('cfg');
    if (!raw) return null;
    const parsed = JSON.parse(decodeURIComponent(escape(atob(raw))));
    const next = deepClone(currentSettings);
    if (['light', 'dark', 'system'].includes(parsed.t)) next.theme = parsed.t;
    if (parsed.v) next.voice = getVoicePreset(parsed.v).id;
    if (Number.isFinite(Number(parsed.r))) next.playback_rate = Number(parsed.r);
    if (['short', 'standard', 'deep'].includes(parsed.l)) next.briefing_length = parsed.l;
    if (parsed.m !== undefined) next.include_markets_in_visual = Boolean(parsed.m);
    if (Array.isArray(parsed.w) && parsed.w.length === TOPIC_ORDER.length) {
      const weights = {};
      TOPIC_ORDER.forEach((k, idx) => {
        weights[k] = Number(parsed.w[idx]) || 0;
      });
      next.topic_weights = normalizeTopicWeights(weights);
    }
    // Vyčistíme ?cfg= z adresního řádku
    window.history.replaceState({}, '', window.location.pathname);
    return next;
  } catch {
    return null;
  }
}
