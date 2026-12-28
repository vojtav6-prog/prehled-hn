/**
 * Správa uživatelských preferencí:
 * - Světlý / Tmavý / Podle systému
 * - Pouze 2 varianty hlasu Antonín
 * - Procentuální priority témat (posuvníky se součtem 100 % a zámky jednotlivých témat)
 */

const STORAGE_KEY = 'prehled_hn_settings_v1';

export const APP_PUBLIC_URL = 'https://vojtav6-prog.github.io/prehled-hn/';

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

export const DEFAULT_TOPIC_LOCKS = {
  nemovitosti_stavba: false,
  makro_politika: false,
  byznys_firmy: false,
  investice_trhy: false,
  tech_ai: false,
};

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
 * Vrátí maximální povolenou hodnotu pro daný nezamčený posuvník (100 - součet zamčených).
 */
export function getMaxAllowedWeight(currentWeights, locks, topicKey) {
  const lockedSum = TOPIC_ORDER.reduce(
    (sum, k) => sum + (k !== topicKey && locks?.[k] ? Math.max(0, Number(currentWeights[k]) || 0) : 0),
    0
  );
  return Math.max(0, 100 - lockedSum);
}

/**
 * Přepočítá priority do přesně 100 % při respektování zamčených témat:
 * - Zamčená témata se nikdy nezmění.
 * - Posuvník nejde přetáhnout nad (100 - součet zamčených).
 * - Pokud jsou všechna ostatní témata zamčená, zůstane na zbývající hodnotě do 100 %.
 */
export function rebalanceTopicWeights(currentWeights, changedKey, rawNewValue, locks = DEFAULT_TOPIC_LOCKS) {
  const safeLocks = locks || DEFAULT_TOPIC_LOCKS;
  if (safeLocks[changedKey]) {
    return { ...currentWeights };
  }

  const lockedKeys = TOPIC_ORDER.filter((k) => k !== changedKey && Boolean(safeLocks[k]));
  const unlockedOthers = TOPIC_ORDER.filter((k) => k !== changedKey && !safeLocks[k]);

  const result = {};
  let lockedSum = 0;
  for (const k of lockedKeys) {
    const fixedVal = Math.max(0, Math.min(100, Math.round(Number(currentWeights[k]) || 0)));
    result[k] = fixedVal;
    lockedSum += fixedVal;
  }

  const maxAllowed = Math.max(0, 100 - lockedSum);

  // Pokud nejsou žádné další odemčené položky, tahle jediná musí držet celý zbytek do 100 %
  if (unlockedOthers.length === 0) {
    result[changedKey] = maxAllowed;
    return result;
  }

  const clamped = Math.max(0, Math.min(maxAllowed, Math.round(Number(rawNewValue) || 0)));
  result[changedKey] = clamped;

  const remaining = maxAllowed - clamped;
  if (remaining <= 0) {
    for (const k of unlockedOthers) result[k] = 0;
    return result;
  }

  const otherCurrentSum = unlockedOthers.reduce(
    (acc, k) => acc + Math.max(0, Number(currentWeights[k]) || 0),
    0
  );
  const exact = {};
  const floored = {};
  let sumFloor = 0;

  for (const k of unlockedOthers) {
    const share =
      otherCurrentSum > 0
        ? Math.max(0, Number(currentWeights[k]) || 0) / otherCurrentSum
        : 1 / unlockedOthers.length;
    exact[k] = share * remaining;
    floored[k] = Math.floor(exact[k]);
    sumFloor += floored[k];
  }

  const diff = remaining - sumFloor;
  const byFrac = [...unlockedOthers].sort((a, b) => exact[b] - floored[b] - (exact[a] - floored[a]));
  for (let i = 0; i < diff; i += 1) {
    floored[byFrac[i]] += 1;
  }

  for (const k of unlockedOthers) {
    result[k] = floored[k];
  }

  return result;
}

export const DEFAULT_PINNED_MARKETS = [
  'EUR',
  'USD',
  'GOLD',
  'BTC',
  'CEZ',
  'KOMB',
  'ERBAG',
  'MONET',
  'SP500',
  'NVDA',
  'AAPL',
  'ASML',
];

export const DEFAULT_SETTINGS = {
  theme: 'light',
  voice: 'antonin',
  playback_rate: 1.0,
  briefing_length: 'standard',
  retention_days: 5,
  include_markets_in_visual: true,
  include_markets_in_audio: false,
  pinned_markets: [...DEFAULT_PINNED_MARKETS],
  topic_weights: { ...DEFAULT_TOPIC_WEIGHTS },
  topic_locks: { ...DEFAULT_TOPIC_LOCKS },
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

function normalizeTopicLocks(rawLocks) {
  const out = { ...DEFAULT_TOPIC_LOCKS };
  if (rawLocks && typeof rawLocks === 'object') {
    for (const key of TOPIC_ORDER) {
      out[key] = Boolean(rawLocks[key]);
    }
  }
  return out;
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
      pinned_markets: Array.isArray(saved.pinned_markets)
        ? saved.pinned_markets.filter((x) => typeof x === 'string')
        : [...DEFAULT_PINNED_MARKETS],
      topic_weights: migrateLegacySectionsToWeights(saved),
      topic_locks: normalizeTopicLocks(saved.topic_locks),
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
