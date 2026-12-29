/**
 * Hlavní řadič PWA aplikace Přehled HN.
 * Pořadí na záložce Dnes:
 *   1. Karta „Spustit briefing“ (vlevo info, vpravo výrazné akcentní tlačítko Play)
 *   2. Kurzy a burzy (Měny & komodity, Pražská burza, Světová burza – rozkliknutelné na graf)
 *   3. Výrazné pohyby (neobvyklé skoky/propady z celého katalogu – rozkliknutelné na graf)
 *   4. Investiční příležitost (horizont 1 rok – rozkliknutelná na detail PRO / PROTI)
 *   5. Komplexní přehled článků
 */

import {
  DEFAULT_PUSH_REGISTRY_URL,
  fetchWorkflowStatus,
  loadArchiveEdition,
  loadArchiveIndex,
  loadBreakingState,
  loadLatestEdition,
  loadPushConfig,
  registerPushSubscription,
  triggerMorningBriefing,
  unregisterPushSubscription,
} from './data.js';
import { BriefingPlayer, formatTime } from './player.js';
import {
  APP_PUBLIC_URL,
  DEFAULT_PINNED_MARKETS,
  DEFAULT_TOPIC_LOCKS,
  DEFAULT_TOPIC_WEIGHTS,
  TOPIC_META,
  TOPIC_ORDER,
  VOICE_PRESETS,
  applyTheme,
  getMaxAllowedWeight,
  loadUserSettings,
  rebalanceTopicWeights,
  saveUserSettings,
} from './settings.js';

const PLAY_ICON_SVG = '<svg width="38" height="38" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
const PAUSE_ICON_SVG = '<svg width="38" height="38" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

const LOCK_CLOSED_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const LOCK_OPEN_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';

const BREAKING_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const DISMISSED_BREAKING_KEY = 'prehled_hn_dismissed_breaking_id';
const TRIGGER_COOLDOWN_MS = 15 * 60 * 1000;
const LAST_TRIGGER_KEY = 'prehled_hn_last_trigger_ts';
const COACH_DISMISSED_KEY = 'prehled_hn_coach_dismissed_v2';

const COACH_STEPS = [
  {
    tab: 'today',
    target: '#btn-play-briefing',
    scrollTarget: null,
    pad: 8,
    title: 'Ranní briefing v 7:00',
    text: 'Klepnutím na modré tlačítko Play spustíte denní audio přehled na pozadí i při zamčeném displeji. V liště dole pak kdykoli změníte rychlost nebo hlas Antonína.',
  },
  {
    tab: 'today',
    target: '#markets-card',
    fallbackTarget: '#sections-list',
    scrollTarget: '#markets-card',
    pad: 6,
    clampInsideSafeArea: true,
    title: 'Kurzy, grafy a investiční tip',
    text: 'Klepnutím na jakoukoli měnu nebo akcii otevřete interaktivní graf. Hned níže najdete také Výrazné pohyby a denní Investiční příležitost s rozborem PRO a PROTI.',
  },
  {
    tab: 'archive',
    target: '#nav-archive',
    scrollTarget: null,
    pad: 4,
    isBottomNav: true,
    title: 'Archiv a ruční spuštění',
    text: 'V Archivu máte vždy posledních 5 vydání k přečtení i poslechu. Pokud dnešní ranní přehled ještě chybí, můžete jej odsud jedním klepnutím vygenerovat.',
  },
  {
    tab: 'settings',
    target: '#nav-settings',
    scrollTarget: '#settings-priorities-section',
    pad: 4,
    isBottomNav: true,
    title: 'Vlastní témata, zámky a akcie',
    text: 'V Nastavení si posuvníky určíte podíl témat (hotový řádek lze zamknout ikonou zámku) a připnete si vlastní sledované akcie a měny.',
  },
  {
    tab: 'settings',
    target: '#settings-notify-install-spotlight',
    scrollTarget: '#settings-notify-install-spotlight',
    scrollToBottom: true,
    pad: 8,
    clampInsideSafeArea: true,
    title: 'Notifikace a ikona na plochu',
    text: 'Tady jedním klepnutím zapnete ranní notifikace na 7:00 a přidáte si Přehled HN přímo na plochu telefonu – můžete si je rovnou aktivovat.',
  },
];

const FALLBACK_MARKET_GROUPS = [
  { id: 'currencies_commodities', label: 'Měny a komodity' },
  { id: 'prague', label: 'Pražská burza (PX)' },
  { id: 'world', label: 'Světová burza' },
];

const state = {
  settings: loadUserSettings(),
  latestEdition: null,
  currentEdition: null,
  isViewingArchive: false,
  archiveEntries: [],
  activeChapterId: null,
  activeSampleId: null,
  deferredInstallPrompt: null,
  swRegistration: null,
  serverVapidPublicKey: '',
  pushRegistryUrl: DEFAULT_PUSH_REGISTRY_URL,
  activeBreakingId: null,
  marketIndexById: new Map(),
  activeChartAsset: null,
  activeChartDays: 30,
};

let player;
let toastTimer = null;
let genPollTimer = null;
let genSmoothTimer = null;
let genVisibilityHandler = null;
let genPollActive = false;
let genPollInFlight = false;
let genDisplayPercent = 0;
let genTargetCeiling = 10;
let genStartedAtMs = 0;
let lastGenErrorReport = '';
let coachStepIndex = 0;
let coachOpen = false;
let coachRafId = 0;

function showToast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('visible'), 2600);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatSpacedCzechDate(isoDateStr, fallbackDisplay) {
  if (isoDateStr && /^\d{4}-\d{2}-\d{2}$/.test(isoDateStr)) {
    const [y, m, d] = isoDateStr.split('-').map(Number);
    return `${d}. ${m}. ${y}`;
  }
  return fallbackDisplay || 'Dnes';
}

function formatShortDate(isoDateStr) {
  if (!isoDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoDateStr)) return isoDateStr || '';
  const [, m, d] = isoDateStr.split('-').map(Number);
  return `${d}. ${m}.`;
}

function formatReleaseTime(generatedAtIso) {
  if (!generatedAtIso) return '7:00';
  const dt = new Date(generatedAtIso);
  if (Number.isNaN(dt.getTime())) return '7:00';
  try {
    return dt.toLocaleTimeString('cs-CZ', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'Europe/Prague',
    });
  } catch {
    return dt.toLocaleTimeString('cs-CZ', { hour: 'numeric', minute: '2-digit' });
  }
}

function formatDelta(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) {
    return { text: '—', cls: 'flat' };
  }
  const num = Number(pct);
  if (Math.abs(num) < 0.005) return { text: '0,00 %', cls: 'flat' };
  const sign = num > 0 ? '+' : '';
  return {
    text: `${sign}${num.toFixed(2).replace('.', ',')} %`,
    cls: num > 0 ? 'up' : 'down',
  };
}

function formatNumberCz(val, decimals = 2) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  const num = Number(val);
  const dec = Math.abs(num) >= 10000 ? 0 : decimals;
  return num.toLocaleString('cs-CZ', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

function formatCurrencyUnit(currency) {
  if (currency === 'CZK') return 'Kč';
  if (currency === 'USD') return '$';
  if (currency === 'EUR') return '€';
  if (currency === 'HKD') return 'HK$';
  if (currency === 'pts') return 'b.';
  return currency || '';
}

function formatAssetPrice(item) {
  if (item.price === null || item.price === undefined) return 'N/A';
  const decimals = Number.isInteger(item.decimals) ? item.decimals : 2;
  const num = formatNumberCz(item.price, decimals);
  const unit = formatCurrencyUnit(item.currency);
  if (unit === '$') return `$${num}`;
  return unit ? `${num} ${unit}` : num;
}

function getPragueNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Prague',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());

  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const hour = Number(map.hour === '24' ? '0' : map.hour);
  return {
    dateIso: `${map.year}-${map.month}-${map.day}`,
    hour: Number.isFinite(hour) ? hour : 0,
  };
}

function isTodayBriefingMissing(latestEdition = state.latestEdition) {
  const { dateIso } = getPragueNow();
  return !latestEdition || latestEdition.date !== dateIso;
}

function getTriggerCooldownRemainingMs() {
  try {
    const last = Number(localStorage.getItem(LAST_TRIGGER_KEY) || '0');
    if (!last) return 0;
    return Math.max(0, TRIGGER_COOLDOWN_MS - (Date.now() - last));
  } catch {
    return 0;
  }
}

function updateMissingTodayBanners() {
  const missing = isTodayBriefingMissing(state.latestEdition);
  const archiveBanner = document.getElementById('archive-missing-banner');

  if (archiveBanner) archiveBanner.hidden = !missing;
  if (!missing) return;

  const remainingMs = getTriggerCooldownRemainingMs();
  const inCooldown = remainingMs > 0;
  const minsLeft = Math.max(1, Math.ceil(remainingMs / 60000));

  const subText = inCooldown
    ? `Generování bylo spuštěno (zámek ${minsLeft} min) – klepnutím zobrazíte aktuální průběh.`
    : 'Pokud ranní automat ještě neproběhl, můžete dnešní vydání vygenerovat ručně.';

  const subArch = document.getElementById('archive-missing-sub');
  if (subArch) subArch.textContent = subText;

  document.querySelectorAll('[data-trigger-briefing]').forEach((btn) => {
    btn.disabled = false;
    btn.textContent = inCooldown ? 'Zobrazit průběh generování' : 'Vygenerovat dnešní přehled';
  });
}

/* ==================== MODAL PRŮBĚHU GENEROVÁNÍ (0–100 %) + DIAGNOSTIKA CHYB ==================== */

function stopGenerationPolling() {
  genPollActive = false;
  genPollInFlight = false;
  if (genPollTimer) {
    clearTimeout(genPollTimer);
    genPollTimer = null;
  }
  if (genSmoothTimer) {
    clearInterval(genSmoothTimer);
    genSmoothTimer = null;
  }
  if (genVisibilityHandler) {
    document.removeEventListener('visibilitychange', genVisibilityHandler);
    genVisibilityHandler = null;
  }
}

function formatElapsedTime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function renderProgressBarOnly(percent, stateClass = '') {
  const pctEl = document.getElementById('gen-pct-num');
  const fillEl = document.getElementById('gen-bar-fill');
  const metaEl = document.getElementById('gen-run-meta');

  const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  genDisplayPercent = clamped;

  if (pctEl) pctEl.textContent = `${clamped} %`;
  if (fillEl) {
    fillEl.style.width = `${clamped}%`;
    fillEl.classList.remove('is-done', 'is-error');
    if (stateClass) fillEl.classList.add(stateClass);
  }
  if (metaEl && genStartedAtMs > 0) {
    metaEl.textContent = `Čas: ${formatElapsedTime(Date.now() - genStartedAtMs)}`;
  }
}

function setGenerationProgressUi({ percent, ceiling = null, phase, stepSub = '', stateClass = '' }) {
  const phaseEl = document.getElementById('gen-phase-text');
  const subEl = document.getElementById('gen-step-sub');

  const nextPct =
    stateClass === 'is-done' || stateClass === 'is-error'
      ? Math.max(0, Math.min(100, Math.round(Number(percent) || 0)))
      : Math.max(genDisplayPercent, Math.min(99, Math.round(Number(percent) || 0)));

  if (ceiling !== null) {
    genTargetCeiling = Math.max(nextPct, Math.min(97, ceiling));
  } else if (!stateClass) {
    genTargetCeiling = Math.max(nextPct, Math.min(97, nextPct + 12));
  }

  renderProgressBarOnly(nextPct, stateClass);
  if (phaseEl && phase !== undefined) phaseEl.textContent = phase;
  if (subEl && stepSub !== undefined) subEl.textContent = stepSub;
}

function startSmoothProgressTicker() {
  if (genSmoothTimer) clearInterval(genSmoothTimer);
  let tickCount = 0;
  genSmoothTimer = setInterval(() => {
    if (!genPollActive) return;
    tickCount += 1;
    const metaEl = document.getElementById('gen-run-meta');
    if (metaEl && genStartedAtMs > 0) {
      metaEl.textContent = `Čas: ${formatElapsedTime(Date.now() - genStartedAtMs)}`;
    }
    if (tickCount % 3 === 0 && genDisplayPercent < genTargetCeiling) {
      renderProgressBarOnly(genDisplayPercent + 1);
    }
  }, 1000);
}

function showGenerationError({ stage, message, httpStatus = null, detail = '', stopPercent = null }) {
  stopGenerationPolling();

  const errBox = document.getElementById('gen-error-box');
  const stageEl = document.getElementById('gen-error-stage');
  const msgEl = document.getElementById('gen-error-msg');
  const detailEl = document.getElementById('gen-error-detail');
  const successBox = document.getElementById('gen-success-actions');

  if (successBox) successBox.hidden = true;

  // Při chybě NIKDY neskáčeme na 100 % – zastavíme lištu červeně na místě, kde se proces zastavil
  const frozenPct =
    stopPercent !== null && stopPercent !== undefined
      ? Math.max(5, Math.min(95, Math.round(Number(stopPercent))))
      : Math.max(5, Math.min(95, genDisplayPercent || 10));
  renderProgressBarOnly(frozenPct, 'is-error');

  const stageText = stage || 'Zpracování požadavku';
  const statusPart = httpStatus !== null && httpStatus !== undefined && httpStatus !== '' && Number(httpStatus) !== 0
    ? ` (HTTP ${httpStatus})`
    : '';
  const fullMessage = `${message || 'Nastala neočekávaná chyba.'}${statusPart}`;

  if (stageEl) stageEl.textContent = `Fáze: ${stageText}`;
  if (msgEl) msgEl.textContent = fullMessage;

  const cleanDetail = String(detail || '').trim();
  if (detailEl) {
    detailEl.textContent = cleanDetail;
    detailEl.hidden = !cleanDetail;
  }

  if (errBox) errBox.hidden = false;

  const lines = [
    `Přehled HN – diagnostika chyby generování`,
    `Čas: ${new Date().toISOString()}`,
    `Průběh při chybě: ${frozenPct} %`,
    `Fáze: ${stageText}`,
    `Zpráva: ${fullMessage}`,
  ];
  if (cleanDetail) lines.push(`Podrobnosti:\n${cleanDetail}`);
  lastGenErrorReport = lines.join('\n');
}

async function startManualGeneration() {
  const modal = document.getElementById('generate-modal');
  const errBox = document.getElementById('gen-error-box');
  const successBox = document.getElementById('gen-success-actions');
  if (!modal) return;

  stopGenerationPolling();
  lastGenErrorReport = '';
  genDisplayPercent = 0;
  genTargetCeiling = 10;
  genStartedAtMs = Date.now();

  if (errBox) errBox.hidden = true;
  if (successBox) successBox.hidden = true;

  modal.hidden = false;
  document.body.style.overflow = 'hidden';

  setGenerationProgressUi({
    percent: 3,
    ceiling: 12,
    phase: 'Odesílám požadavek…',
    stepSub: 'Spojuji se se službou pro přípravu vydání',
  });

  const triggerStartedAt = Date.now();
  const inLocalCooldown = getTriggerCooldownRemainingMs() > 0;
  let baselineRunId = null;
  let waitForNewRun = !inLocalCooldown;

  if (!inLocalCooldown) {
    try {
      const prevStatus = await fetchWorkflowStatus(state.pushRegistryUrl);
      if (prevStatus && prevStatus.found && prevStatus.run_id) {
        baselineRunId = prevStatus.run_id;
      }
    } catch {
      // Pokud selže i spuštění níže, zobrazíme přesnou chybu tam
    }

    try {
      const res = await triggerMorningBriefing(state.pushRegistryUrl);
      try {
        localStorage.setItem(LAST_TRIGGER_KEY, String(Date.now()));
      } catch {
        // ignore
      }
      updateMissingTodayBanners();

      if (res && res.cooldown) {
        waitForNewRun = false;
        setGenerationProgressUi({
          percent: 12,
          ceiling: 24,
          phase: 'Generování už nedávno proběhlo – ověřuji aktuální stav…',
          stepSub: 'Načítám průběh přípravy dnešního přehledu',
        });
      } else {
        setGenerationProgressUi({
          percent: 8,
          ceiling: 20,
          phase: 'Čekám na spuštění generátoru…',
          stepSub: 'Požadavek byl přijat do fronty',
        });
      }
    } catch (err) {
      setGenerationProgressUi({
        percent: 8,
        phase: 'Odeslání požadavku se nezdařilo.',
        stepSub: '',
        stateClass: 'is-error',
      });
      showGenerationError({
        stage: err?.stage || 'Spojení se službou',
        message: err?.message || String(err),
        httpStatus: err?.httpStatus ?? null,
        detail: err?.responseBody || (err?.name === 'AbortError' ? 'Vypršel časový limit při čekání na odpověď služby.' : ''),
        stopPercent: 8,
      });
      return;
    }
  } else {
    setGenerationProgressUi({
      percent: 12,
      ceiling: 24,
      phase: 'Načítám aktuální průběh generování…',
      stepSub: 'Ověřuji stav přípravy dnešního přehledu',
    });
  }

  genPollActive = true;
  startSmoothProgressTicker();
  const pollStartedAt = Date.now();
  const MAX_POLL_DURATION_MS = 10 * 60 * 1000;
  const MAX_CONSECUTIVE_POLL_FAILURES = 5;
  let consecutivePollFailures = 0;

  const isHardConfigError = (err) => {
    const code = Number(err?.httpStatus || 0);
    if (code === 401 || code === 403) return true;
    const stage = String(err?.stage || '').toLowerCase();
    return stage.includes('oprávnění') || stage.includes('konfigurace');
  };

  const pollOnce = async () => {
    if (!genPollActive || genPollInFlight) return;
    genPollInFlight = true;

    if (Date.now() - pollStartedAt > MAX_POLL_DURATION_MS) {
      genPollInFlight = false;
      setGenerationProgressUi({
        percent: Math.min(90, genDisplayPercent),
        phase: 'Generování překročilo časový limit.',
        stepSub: '',
        stateClass: 'is-error',
      });
      showGenerationError({
        stage: 'Časový limit',
        message: 'Příprava dnešního přehledu trvá déle než 10 minut.',
        detail: 'Zkuste za chvilku obnovit záložku Dnes nebo spustit generování později.',
        stopPercent: Math.min(90, genDisplayPercent),
      });
      return;
    }

    let st;
    try {
      st = await fetchWorkflowStatus(state.pushRegistryUrl);
      consecutivePollFailures = 0;
    } catch (err) {
      genPollInFlight = false;
      if (!genPollActive) return;

      consecutivePollFailures += 1;
      const shouldFailNow = isHardConfigError(err) || consecutivePollFailures >= MAX_CONSECUTIVE_POLL_FAILURES;

      if (!shouldFailNow) {
        const subEl = document.getElementById('gen-step-sub');
        if (subEl) {
          subEl.textContent = `Znovu ověřuji stav… (${consecutivePollFailures}/${MAX_CONSECUTIVE_POLL_FAILURES})`;
        }
        genPollTimer = setTimeout(pollOnce, 5000);
        return;
      }

      setGenerationProgressUi({
        percent: Math.min(90, genDisplayPercent),
        phase: 'Nepodařilo se načíst průběh generování.',
        stepSub: '',
        stateClass: 'is-error',
      });
      showGenerationError({
        stage: err?.stage || 'Kontrola průběhu',
        message: err?.message || String(err),
        httpStatus: err?.httpStatus ?? null,
        detail: err?.responseBody || 'Služba opakovaně neodpověděla (5 pokusů v řadě). Zkuste prosím obnovit záložku Dnes za chvíli.',
        stopPercent: Math.min(90, genDisplayPercent),
      });
      return;
    } finally {
      genPollInFlight = false;
    }

    if (!genPollActive) return;

    const runCreatedMs = st?.created_at ? Date.parse(st.created_at) : 0;
    const isNewRun =
      Boolean(st?.found) &&
      (st.status === 'queued' ||
        st.status === 'waiting' ||
        st.status === 'in_progress' ||
        (baselineRunId !== null && st.run_id !== baselineRunId) ||
        (runCreatedMs > 0 && runCreatedMs >= triggerStartedAt - 30000));

    if (waitForNewRun && !isNewRun) {
      const waitedSec = Math.round((Date.now() - pollStartedAt) / 1000);
      if (waitedSec > 75) {
        setGenerationProgressUi({
          percent: Math.max(12, genDisplayPercent),
          phase: 'Generátor se nepodařilo včas spustit.',
          stepSub: '',
          stateClass: 'is-error',
        });
        showGenerationError({
          stage: 'Zahájení generování',
          message: 'Nový proces se neobjevil do 75 sekund od požadavku.',
          detail: 'Zkontrolujte prosím platnost přístupového tokenu v nastavení služby a zkuste to znovu.',
          stopPercent: Math.max(12, genDisplayPercent),
        });
        return;
      }
      setGenerationProgressUi({
        percent: Math.max(10, genDisplayPercent),
        ceiling: 18,
        phase: 'Čekám na spuštění generátoru…',
        stepSub: 'Požadavek čeká ve frontě na zahájení',
      });
      genPollTimer = setTimeout(pollOnce, 5000);
      return;
    }

    waitForNewRun = false;

    if (st?.status === 'completed') {
      if (st.conclusion === 'success') {
        stopGenerationPolling();
        setGenerationProgressUi({
          percent: 100,
          phase: 'Hotovo! Stahuji čerstvý dnešní přehled…',
          stepSub: '',
          stateClass: 'is-done',
        });

        await Promise.allSettled([
          fetchAndShowLatest({ showFeedback: false }),
          renderArchiveTab(),
          refreshBreakingBanner(),
        ]);

        setGenerationProgressUi({
          percent: 100,
          phase: 'Hotovo! Nový dnešní přehled je připravený.',
          stepSub: state.latestEdition ? `Vydání: ${state.latestEdition.display_date}` : '',
          stateClass: 'is-done',
        });
        if (successBox) successBox.hidden = false;
        return;
      }

      const failPct =
        typeof st.percent === 'number' && st.percent > 0 && st.percent < 100
          ? st.percent
          : Math.max(15, Math.min(85, genDisplayPercent || 40));

      setGenerationProgressUi({
        percent: failPct,
        phase: st.phase || 'Generování se zastavilo chybou.',
        stepSub: '',
        stateClass: 'is-error',
      });
      showGenerationError({
        stage: st.phase ? st.phase.replace(/^Generování se zastavilo ve fázi:\s*/i, '') : 'Příprava dnešního vydání',
        message: 'Příprava dnešního přehledu se nedokončila.',
        detail: st.detail || 'Došlo k dočasné chybě při generování dat nebo audia. Zkuste to prosím za pár minut znovu.',
        stopPercent: failPct,
      });
      return;
    }

    const serverPct = typeof st?.percent === 'number' ? st.percent : 15;
    const nextCeiling = Math.min(96, Math.max(serverPct + 14, genDisplayPercent + 4));

    setGenerationProgressUi({
      percent: serverPct,
      ceiling: nextCeiling,
      phase: st?.phase || 'Generuji dnešní přehled a audio…',
      stepSub: st?.detail || '',
    });

    genPollTimer = setTimeout(pollOnce, 5000);
  };

  genVisibilityHandler = () => {
    if (document.visibilityState === 'visible' && genPollActive && !genPollInFlight) {
      if (genPollTimer) {
        clearTimeout(genPollTimer);
        genPollTimer = null;
      }
      pollOnce();
    }
  };
  document.addEventListener('visibilitychange', genVisibilityHandler);

  genPollTimer = setTimeout(pollOnce, inLocalCooldown ? 300 : 3000);
}

/* ==================== INTERAKTIVNÍ SPOTLIGHT PRŮVODCE (5 KROKŮ) ==================== */

function getCoachTargetElement(step) {
  let el = step.target ? document.querySelector(step.target) : null;
  if (!el || el.hidden || el.getBoundingClientRect().height < 4) {
    el = step.fallbackTarget ? document.querySelector(step.fallbackTarget) : null;
  }
  return el;
}

function updateCoachSpotlightLayout() {
  if (!coachOpen) return;
  const step = COACH_STEPS[coachStepIndex];
  if (!step) return;

  const target = getCoachTargetElement(step);
  const topMask = document.getElementById('coach-mask-top');
  const bottomMask = document.getElementById('coach-mask-bottom');
  const leftMask = document.getElementById('coach-mask-left');
  const rightMask = document.getElementById('coach-mask-right');
  const ring = document.getElementById('coach-ring');
  const bubble = document.getElementById('coach-bubble');
  if (!topMask || !bottomMask || !leftMask || !rightMask || !ring || !bubble) return;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = step.pad ?? 6;

  let left = Math.round(vw * 0.1);
  let top = Math.round(vh * 0.2);
  let right = Math.round(vw * 0.9);
  let bottom = Math.round(vh * 0.45);

  if (target) {
    const r = target.getBoundingClientRect();
    left = Math.max(6, Math.round(r.left - pad));
    right = Math.min(vw - 6, Math.round(r.right + pad));
    top = Math.round(r.top - pad);
    bottom = Math.round(r.bottom + pad);

    if (step.clampInsideSafeArea) {
      const topbarH = document.querySelector('.topbar')?.getBoundingClientRect().height || 60;
      const miniPlayer = document.getElementById('mini-player');
      const miniRect = miniPlayer ? miniPlayer.getBoundingClientRect() : null;
      const safeTop = Math.round(topbarH + 6);
      const safeBottom = miniRect ? Math.round(miniRect.top - 8) : vh - 160;
      top = Math.max(safeTop, top);
      bottom = Math.min(safeBottom, bottom);
      if (bottom - top < 84) {
        bottom = Math.min(vh - 80, top + 120);
      }
    } else {
      top = Math.max(4, top);
      bottom = Math.min(vh - 4, bottom);
    }
  }

  const width = Math.max(40, right - left);
  const height = Math.max(36, bottom - top);

  topMask.style.top = '0px';
  topMask.style.left = '0px';
  topMask.style.width = `${vw}px`;
  topMask.style.height = `${top}px`;

  bottomMask.style.top = `${top + height}px`;
  bottomMask.style.left = '0px';
  bottomMask.style.width = `${vw}px`;
  bottomMask.style.height = `${Math.max(0, vh - (top + height))}px`;

  leftMask.style.top = `${top}px`;
  leftMask.style.left = '0px';
  leftMask.style.width = `${left}px`;
  leftMask.style.height = `${height}px`;

  rightMask.style.top = `${top}px`;
  rightMask.style.left = `${left + width}px`;
  rightMask.style.width = `${Math.max(0, vw - (left + width))}px`;
  rightMask.style.height = `${height}px`;

  ring.style.top = `${top}px`;
  ring.style.left = `${left}px`;
  ring.style.width = `${width}px`;
  ring.style.height = `${height}px`;

  // Umístění bubliny nad nebo pod zvýrazněný prvek (vždy uvnitř viewportu)
  const bubbleRect = bubble.getBoundingClientRect();
  const bubbleW = bubbleRect.width || Math.min(360, vw - 24);
  const bubbleH = bubbleRect.height || 180;
  const gap = 14;

  const bottomLimit = step.isBottomNav
    ? top - gap
    : (document.getElementById('mini-player')?.getBoundingClientRect().top || vh) - 10;

  const spaceBelow = bottomLimit - (top + height + gap);
  const spaceAbove = top - gap - 12;

  let bubbleTop;
  if (!step.isBottomNav && spaceBelow >= bubbleH) {
    bubbleTop = top + height + gap;
  } else if (spaceAbove >= bubbleH) {
    bubbleTop = top - bubbleH - gap;
  } else {
    bubbleTop = Math.max(12, Math.min(vh - bubbleH - 12, spaceBelow >= spaceAbove ? top + height + gap : 12));
  }

  const centerTargetX = left + width / 2;
  const bubbleLeft = Math.max(12, Math.min(vw - bubbleW - 12, Math.round(centerTargetX - bubbleW / 2)));

  bubble.style.top = `${Math.round(bubbleTop)}px`;
  bubble.style.left = `${bubbleLeft}px`;
}

function scheduleCoachRelayout() {
  if (!coachOpen) return;
  if (coachRafId) cancelAnimationFrame(coachRafId);
  coachRafId = requestAnimationFrame(() => {
    coachRafId = 0;
    updateCoachSpotlightLayout();
  });
}

function showCoachStep(index) {
  coachStepIndex = Math.max(0, Math.min(COACH_STEPS.length - 1, index));
  const step = COACH_STEPS[coachStepIndex];
  const isFirst = coachStepIndex === 0;
  const isLast = coachStepIndex === COACH_STEPS.length - 1;

  if (step.tab) {
    switchTab(step.tab);
  }

  const badgeEl = document.getElementById('coach-step-badge');
  const dotsEl = document.getElementById('coach-dots');
  const titleEl = document.getElementById('coach-title');
  const textEl = document.getElementById('coach-text');
  const prevBtn = document.getElementById('btn-coach-prev');
  const nextBtn = document.getElementById('btn-coach-next');

  if (badgeEl) badgeEl.textContent = `${coachStepIndex + 1} / ${COACH_STEPS.length}`;
  if (dotsEl) {
    Array.from(dotsEl.children).forEach((dot, idx) => {
      dot.classList.toggle('active', idx <= coachStepIndex);
    });
  }
  if (titleEl) titleEl.textContent = step.title;
  if (textEl) textEl.textContent = step.text;
  if (prevBtn) prevBtn.hidden = isFirst;
  if (nextBtn) nextBtn.textContent = isLast ? 'Hotovo' : 'Další';

  if (step.scrollToBottom) {
    const scrollEl = step.scrollTarget ? document.querySelector(step.scrollTarget) : null;
    if (scrollEl) {
      scrollEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
    } else {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    }
  } else if (step.scrollTarget) {
    const scrollEl = document.querySelector(step.scrollTarget);
    if (scrollEl) {
      const topbarH = document.querySelector('.topbar')?.getBoundingClientRect().height || 62;
      const y = scrollEl.getBoundingClientRect().top + window.scrollY - topbarH - 12;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    }
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  updateCoachSpotlightLayout();
  setTimeout(updateCoachSpotlightLayout, 140);
  setTimeout(updateCoachSpotlightLayout, 380);
}

function closeCoach({ returnToToday = false } = {}) {
  const chk = document.getElementById('chk-coach-dont-show');
  if (chk && chk.checked) {
    try {
      localStorage.setItem(COACH_DISMISSED_KEY, '1');
    } catch {
      // ignore
    }
  }
  coachOpen = false;
  window.removeEventListener('resize', scheduleCoachRelayout);
  window.removeEventListener('scroll', scheduleCoachRelayout, true);
  const root = document.getElementById('coach-root');
  if (root) root.hidden = true;
  if (returnToToday) {
    switchTab('today');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function maybeShowCoach() {
  try {
    if (localStorage.getItem(COACH_DISMISSED_KEY) === '1') return;
  } catch {
    return;
  }
  const root = document.getElementById('coach-root');
  if (!root) return;

  coachOpen = true;
  const chk = document.getElementById('chk-coach-dont-show');
  if (chk) chk.checked = true;
  root.hidden = false;

  window.addEventListener('resize', scheduleCoachRelayout);
  window.addEventListener('scroll', scheduleCoachRelayout, true);
  showCoachStep(0);
}

/* ==================== BREAKING NEWS PROUŽEK (DO 12 HODIN) ==================== */

async function refreshBreakingBanner() {
  const banner = document.getElementById('breaking-banner');
  const titleEl = document.getElementById('breaking-title');
  const summaryEl = document.getElementById('breaking-summary');
  if (!banner || !titleEl || !summaryEl) return;

  const hideBanner = () => {
    titleEl.textContent = '';
    summaryEl.textContent = '';
    banner.hidden = true;
  };

  const data = await loadBreakingState();
  const alert = data?.latest_alert;
  const cleanTitle = typeof alert?.title === 'string' ? alert.title.trim() : '';
  const cleanSummary = typeof alert?.summary === 'string' ? alert.summary.trim() : '';

  if (!alert || !cleanTitle || !alert.published_at) {
    hideBanner();
    return;
  }

  const publishedMs = Date.parse(alert.published_at);
  if (Number.isNaN(publishedMs) || Date.now() - publishedMs > BREAKING_MAX_AGE_MS) {
    hideBanner();
    return;
  }

  const dismissedId = localStorage.getItem(DISMISSED_BREAKING_KEY) || '';
  if (alert.id && dismissedId === alert.id) {
    hideBanner();
    return;
  }

  state.activeBreakingId = alert.id || alert.published_at;
  titleEl.textContent = cleanTitle;
  summaryEl.textContent = cleanSummary ? ` ${cleanSummary}` : '';
  banner.hidden = false;
}

/* ==================== VYKRESLOVÁNÍ ZÁLOŽKY DNES ==================== */

function indexMarketItems(markets) {
  state.marketIndexById = new Map();
  const items = Array.isArray(markets?.items) ? markets.items : [];
  for (const it of items) {
    state.marketIndexById.set(it.id, it);
  }
}

function renderEdition(edition, { isArchive = false } = {}) {
  state.currentEdition = edition;
  state.isViewingArchive = isArchive;

  const returnRow = document.getElementById('archive-return-row');
  if (returnRow) returnRow.hidden = !isArchive;

  const formattedDate = formatSpacedCzechDate(edition.date, edition.display_date);
  const heroDateEl = document.getElementById('hero-date');
  const heroTimeEl = document.getElementById('hero-time');
  if (heroDateEl) heroDateEl.textContent = formattedDate;
  if (heroTimeEl) heroTimeEl.textContent = formatReleaseTime(edition.generated_at);

  indexMarketItems(edition.markets);
  renderMarkets(edition.markets);
  renderNotableMovers(edition.markets);
  renderInvestmentOpportunity(edition.investment_opportunity);
  renderSections(edition);
  renderFooter(edition);
  renderMarketPicker(edition.markets);

  player.loadEdition(edition);
  updateHeroPlayButton(player.isPlaying(), player.isAudioAvailable());
}

/* ---------- 2. KURZY A BURZY (3 SKUPINY, KLIKATELNÉ NA GRAF) ---------- */

function renderMarkets(markets) {
  const card = document.getElementById('markets-card');
  const container = document.getElementById('markets-groups-container');
  if (!card || !container) return;

  if (!state.settings.include_markets_in_visual || !markets) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  const asOfEl = document.getElementById('markets-asof');
  if (asOfEl) asOfEl.textContent = `ČNB ${markets.cnb_date || ''} · PX · Svět`;

  const allItems = Array.isArray(markets.items) ? markets.items : [];
  const groups = Array.isArray(markets.groups) && markets.groups.length
    ? markets.groups
    : FALLBACK_MARKET_GROUPS;

  // Zpětná kompatibilita pro případné starší archivní vydání bez pole items
  if (!allItems.length) {
    const legacyCur = Array.isArray(markets.currencies) ? markets.currencies : [];
    const legacyStk = Array.isArray(markets.stocks) ? markets.stocks : [];
    container.innerHTML = `
      <div class="markets-group-label">Měny (ČNB)</div>
      <div class="ticker-strip">${legacyCur
        .map((c) => {
          const d = formatDelta(c.change_pct);
          return `<div class="ticker-cell"><div class="ticker-top"><span class="ticker-name">${escapeHtml(c.code)}</span><span class="ticker-delta ${d.cls}">${d.text}</span></div><div class="ticker-value">${formatNumberCz(c.rate, 2)} Kč</div></div>`;
        })
        .join('')}</div>
      <div class="markets-group-label">Pražská burza</div>
      <div class="ticker-strip">${legacyStk
        .map((s) => {
          const d = formatDelta(s.change_pct);
          return `<div class="ticker-cell"><div class="ticker-top"><span class="ticker-name">${escapeHtml(s.name)}</span><span class="ticker-delta ${d.cls}">${d.text}</span></div><div class="ticker-value">${formatNumberCz(s.price, 1)} ${formatCurrencyUnit(s.currency)}</div></div>`;
        })
        .join('')}</div>
    `;
    return;
  }

  const pinnedSet = new Set(
    Array.isArray(state.settings.pinned_markets)
      ? state.settings.pinned_markets
      : DEFAULT_PINNED_MARKETS
  );

  const htmlBlocks = groups
    .map((grp) => {
      const groupItems = allItems.filter((it) => it.group === grp.id && pinnedSet.has(it.id));
      if (!groupItems.length) return '';

      const tiles = groupItems
        .map((it) => {
          const delta = formatDelta(it.change_pct);
          return `
            <button type="button" class="ticker-cell ticker-clickable" data-chart-id="${escapeHtml(it.id)}" aria-label="Zobrazit graf ${escapeHtml(it.name)}">
              <div class="ticker-top">
                <span class="ticker-name" title="${escapeHtml(it.symbol)}">${escapeHtml(it.name)}</span>
                <span class="ticker-delta ${delta.cls}">${delta.text}</span>
              </div>
              <div class="ticker-value">${escapeHtml(formatAssetPrice(it))}</div>
            </button>
          `;
        })
        .join('');

      return `
        <div class="markets-group-label">${escapeHtml(grp.label)}</div>
        <div class="ticker-strip">${tiles}</div>
      `;
    })
    .filter(Boolean);

  container.innerHTML = htmlBlocks.length
    ? htmlBlocks.join('')
    : '<div class="empty-state">V Nastavení si vyberte alespoň jeden titul ke sledování.</div>';

  container.querySelectorAll('[data-chart-id]').forEach((btn) => {
    btn.addEventListener('click', () => openChartModal(btn.dataset.chartId));
  });
}

/* ---------- 3. VÝRAZNÉ POHYBY (Z CELÉHO KATALOGU, KLIKATELNÉ NA GRAF) ---------- */

function renderNotableMovers(markets) {
  const section = document.getElementById('movers-section');
  const grid = document.getElementById('movers-grid');
  if (!section || !grid) return;

  const movers = Array.isArray(markets?.notable_movers) ? markets.notable_movers : [];
  if (!state.settings.include_markets_in_visual || !movers.length) {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  grid.innerHTML = movers
    .map((m) => {
      const delta = formatDelta(m.highlight_pct ?? m.change_pct);
      return `
        <button type="button" class="mover-pill" data-chart-id="${escapeHtml(m.id)}" aria-label="Zobrazit graf ${escapeHtml(m.name)}">
          <div class="mover-top">
            <strong class="mover-name">${escapeHtml(m.name)}</strong>
            <span class="ticker-delta ${delta.cls}">${delta.text}</span>
          </div>
          <div class="mover-bottom">
            <span class="mover-reason">${escapeHtml(m.reason || '')}</span>
            <span class="mover-price">${escapeHtml(formatAssetPrice(m))}</span>
          </div>
        </button>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-chart-id]').forEach((btn) => {
    btn.addEventListener('click', () => openChartModal(btn.dataset.chartId));
  });
}

/* ---------- 4. INVESTIČNÍ PŘÍLEŽITOST (HORIZONT 1 ROK) ---------- */

function renderInvestmentOpportunity(opp) {
  const section = document.getElementById('opportunity-section');
  if (!section) return;

  if (!opp || !opp.name || !opp.summary) {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  const tickerEl = document.getElementById('opp-ticker');
  const titleEl = document.getElementById('opp-title');
  const summaryEl = document.getElementById('opp-summary');

  if (tickerEl) {
    tickerEl.textContent = opp.ticker || opp.asset_type || '';
    tickerEl.hidden = !tickerEl.textContent;
  }
  if (titleEl) titleEl.textContent = opp.name;
  if (summaryEl) summaryEl.textContent = opp.summary;
}

function openOpportunityModal() {
  const opp = state.currentEdition?.investment_opportunity;
  const modal = document.getElementById('opportunity-modal');
  if (!opp || !modal) return;

  const metaEl = document.getElementById('opp-modal-meta');
  const titleEl = document.getElementById('opp-modal-title');
  const thesisEl = document.getElementById('opp-modal-thesis');
  const prosEl = document.getElementById('opp-modal-pros');
  const consEl = document.getElementById('opp-modal-cons');

  const metaParts = [opp.asset_type, opp.ticker, `Horizont: ${opp.horizon || '1 rok'}`].filter(Boolean);
  if (metaEl) metaEl.textContent = metaParts.join(' · ');
  if (titleEl) titleEl.textContent = opp.name;

  if (thesisEl) {
    const paras = String(opp.thesis || opp.summary || '')
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    thesisEl.innerHTML = paras.map((p) => `<p>${escapeHtml(p)}</p>`).join('');
  }

  if (prosEl) {
    prosEl.innerHTML = (opp.pros || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  }
  if (consEl) {
    consEl.innerHTML = (opp.cons || []).map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  }

  modal.hidden = false;
  document.body.style.overflow = 'hidden';
}

/* ---------- INTERAKTIVNÍ SVG GRAF KURZU / AKCIE ---------- */

function openChartModal(assetId) {
  const asset = state.marketIndexById.get(assetId);
  const modal = document.getElementById('chart-modal');
  if (!asset || !modal) return;

  state.activeChartAsset = asset;
  state.activeChartDays = 30;
  renderChartModalContent();

  modal.hidden = false;
  document.body.style.overflow = 'hidden';
}

function renderChartModalContent() {
  const asset = state.activeChartAsset;
  if (!asset) return;

  const symEl = document.getElementById('chart-modal-symbol');
  const titleEl = document.getElementById('chart-modal-title');
  const priceEl = document.getElementById('chart-modal-price');
  const deltaEl = document.getElementById('chart-modal-delta');
  const svgWrap = document.getElementById('chart-svg-wrap');
  const statsGrid = document.getElementById('chart-stats-grid');

  if (symEl) symEl.textContent = `${asset.symbol} · ${asset.currency}`;
  if (titleEl) titleEl.textContent = asset.name;
  if (priceEl) priceEl.textContent = formatAssetPrice(asset);

  const dayDelta = formatDelta(asset.change_pct);
  if (deltaEl) {
    deltaEl.textContent = `1D ${dayDelta.text}`;
    deltaEl.className = `ticker-delta ${dayDelta.cls}`;
  }

  document.querySelectorAll('#chart-range-tabs button').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.days) === state.activeChartDays);
  });

  const allDates = Array.isArray(asset.dates) ? asset.dates : [];
  const allCloses = Array.isArray(asset.closes) ? asset.closes : [];

  // 30 dní ≈ 22 obchodních dnů, 90 dní ≈ všech až 65 bodů
  const sliceLen = state.activeChartDays <= 30 ? 23 : allCloses.length;
  const closes = allCloses.slice(-sliceLen);
  const dates = allDates.slice(-sliceLen);

  if (closes.length < 2) {
    if (svgWrap) {
      svgWrap.innerHTML = '<div class="chart-empty">Pro tento titul je k dispozici pouze poslední zavírací cena bez delší historie.</div>';
    }
    if (statsGrid) {
      statsGrid.innerHTML = `
        <div class="chart-stat"><span>Aktuální cena</span><strong>${escapeHtml(formatAssetPrice(asset))}</strong></div>
        <div class="chart-stat"><span>Denní změna</span><strong>${dayDelta.text}</strong></div>
      `;
    }
    return;
  }

  const minVal = Math.min(...closes);
  const maxVal = Math.max(...closes);
  const span = maxVal - minVal || Math.max(1, maxVal * 0.02);
  const firstVal = closes[0];
  const lastVal = closes[closes.length - 1];
  const periodPct = firstVal > 0 ? ((lastVal - firstVal) / firstVal) * 100 : 0;
  const isUp = periodPct >= 0;
  const strokeColor = isUp ? 'var(--positive)' : 'var(--negative)';

  const W = 340;
  const H = 164;
  const padL = 8;
  const padR = 8;
  const padT = 14;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const pts = closes.map((val, i) => {
    const x = padL + (i / (closes.length - 1)) * innerW;
    const y = padT + (1 - (val - minVal) / span) * innerH;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  });

  const linePath = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
  const areaPath = `${linePath} L${pts[pts.length - 1][0]},${padT + innerH} L${pts[0][0]},${padT + innerH} Z`;
  const midY = (padT + innerH / 2).toFixed(1);
  const gradId = isUp ? 'chartGradUp' : 'chartGradDown';

  const startLabel = formatShortDate(dates[0]);
  const midLabel = formatShortDate(dates[Math.floor(dates.length / 2)]);
  const endLabel = formatShortDate(dates[dates.length - 1]);

  if (svgWrap) {
    svgWrap.innerHTML = `
      <svg class="price-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Graf vývoje ceny ${escapeHtml(asset.name)}">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${strokeColor}" stop-opacity="0.24" />
            <stop offset="100%" stop-color="${strokeColor}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" class="chart-grid-line" />
        <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" class="chart-grid-line" />
        <line x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}" class="chart-grid-line" />
        <path d="${areaPath}" fill="url(#${gradId})" />
        <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
        <circle cx="${pts[pts.length - 1][0]}" cy="${pts[pts.length - 1][1]}" r="4" fill="${strokeColor}" />
        <text x="${padL}" y="${H - 6}" class="chart-axis-text">${escapeHtml(startLabel)}</text>
        <text x="${W / 2}" y="${H - 6}" text-anchor="middle" class="chart-axis-text">${escapeHtml(midLabel)}</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" class="chart-axis-text">${escapeHtml(endLabel)}</text>
      </svg>
    `;
  }

  const periodDelta = formatDelta(periodPct);
  const weekDelta = formatDelta(asset.week_change_pct);
  const dec = Number.isInteger(asset.decimals) ? asset.decimals : 2;
  const unit = formatCurrencyUnit(asset.currency);
  const fmtStat = (v) => (unit === '$' ? `$${formatNumberCz(v, dec)}` : `${formatNumberCz(v, dec)} ${unit}`.trim());

  if (statsGrid) {
    statsGrid.innerHTML = `
      <div class="chart-stat"><span>Změna (${state.activeChartDays} dní)</span><strong class="stat-${periodDelta.cls}">${periodDelta.text}</strong></div>
      <div class="chart-stat"><span>Týdenní změna</span><strong class="stat-${weekDelta.cls}">${weekDelta.text}</strong></div>
      <div class="chart-stat"><span>Minimum (${state.activeChartDays}D)</span><strong>${escapeHtml(fmtStat(minVal))}</strong></div>
      <div class="chart-stat"><span>Maximum (${state.activeChartDays}D)</span><strong>${escapeHtml(fmtStat(maxVal))}</strong></div>
    `;
  }
}

function closeModalById(modalId) {
  if (modalId === 'generate-modal') {
    stopGenerationPolling();
  }
  const modal = document.getElementById(modalId);
  if (modal) modal.hidden = true;
  const anyOpen = Array.from(document.querySelectorAll('.sheet-backdrop')).some((el) => !el.hidden);
  if (!anyOpen) document.body.style.overflow = '';
}

/* ---------- 5. KOMPLEXNÍ PŘEHLED ČLÁNKŮ ---------- */

function renderSections(edition) {
  const container = document.getElementById('sections-list');
  if (!container) return;

  const weights = state.settings.topic_weights || DEFAULT_TOPIC_WEIGHTS;
  const activeVariant = edition.audio?.variants?.[state.settings.voice];
  const chapters = activeVariant?.chapters || edition.audio?.chapters || [];
  const chapterIds = new Set(chapters.map((c) => c.id));
  const sections = Array.isArray(edition.sections) ? edition.sections : [];

  const visibleSections = sections
    .filter((sec) => Number(weights[sec.id] ?? 10) > 0)
    .sort((a, b) => {
      const wa = Number(weights[a.id] ?? 0);
      const wb = Number(weights[b.id] ?? 0);
      if (wb !== wa) return wb - wa;
      return TOPIC_ORDER.indexOf(a.id) - TOPIC_ORDER.indexOf(b.id);
    });

  if (!visibleSections.length) {
    container.innerHTML =
      '<div class="empty-state">V Nastavení máte všechna témata na 0 %. Zvyšte prioritu alespoň u jednoho tématu.</div>';
    return;
  }

  container.innerHTML = visibleSections
    .map((sec, idx) => {
      const weight = Number(weights[sec.id] ?? 0);
      const hasChapter = chapterIds.has(sec.id) && edition.audio?.ready !== false;
      const isPlayingHere = state.activeChapterId === sec.id && player.isPlaying();
      const isLead = idx === 0;

      const pointsHtml = (sec.summary_points || [])
        .map((pt) => `<li>${escapeHtml(pt)}</li>`)
        .join('');

      const paragraphsHtml = String(sec.text_body || '')
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `<p>${escapeHtml(p)}</p>`)
        .join('');

      const sourcesHtml = (sec.sources || []).length
        ? `
          <div class="topic-sources">
            <div class="sources-label">Původní články a zdroje</div>
            <div class="source-links">
              ${sec.sources
                .map(
                  (src) => `
                <a class="source-link" href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">
                  <span>${escapeHtml(src.title)}</span>
                  <span class="source-domain">${escapeHtml(src.source)} ↗</span>
                </a>`
                )
                .join('')}
            </div>
          </div>
        `
        : '';

      const jumpButton = hasChapter
        ? `<button type="button" class="btn-jump-chapter" data-jump-chapter="${escapeHtml(sec.id)}">▶ Přehrát od této sekce</button>`
        : '<span class="topic-muted-pill">Audio pro tuto sekci není k dispozici</span>';

      return `
        <article class="topic-item ${isPlayingHere ? 'is-playing-chapter' : ''}" data-section-id="${escapeHtml(sec.id)}">
          <button type="button" class="topic-header" aria-expanded="false">
            <div class="topic-top-row">
              <div class="topic-badges">
                <span class="topic-tag">${escapeHtml(sec.label)}</span>
                <span class="topic-weight-pill">${weight} %</span>
                ${isLead ? '<span class="topic-lead-badge">Hlavní téma</span>' : ''}
                <span class="topic-playing-pill">● Právě hraje</span>
              </div>
              <svg class="topic-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <h3 class="topic-headline">${escapeHtml(sec.headline)}</h3>
          </button>

          <div class="topic-body">
            <div class="topic-toolbar">
              ${jumpButton}
            </div>
            ${pointsHtml ? `<ul class="topic-points">${pointsHtml}</ul>` : ''}
            <div class="topic-paragraphs">${paragraphsHtml}</div>
            ${sourcesHtml}
          </div>
        </article>
      `;
    })
    .join('');

  container.querySelectorAll('.topic-header').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.topic-item');
      const willOpen = !card.classList.contains('open');
      card.classList.toggle('open', willOpen);
      btn.setAttribute('aria-expanded', String(willOpen));
    });
  });

  container.querySelectorAll('[data-jump-chapter]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      player.jumpToChapter(btn.dataset.jumpChapter);
    });
  });
}

function renderFooter(edition) {
  const footer = document.getElementById('edition-footer');
  if (!footer) return;
  const sources = (edition.sources_used || []).join(', ');
  const count = edition.articles_analyzed || 0;
  const generatedTime = edition.generated_at
    ? new Date(edition.generated_at).toLocaleString('cs-CZ', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
  footer.innerHTML = `
    <strong>Aktualizováno:</strong> ${escapeHtml(generatedTime || edition.display_date)}
    ${count ? ` · Zpracováno ${count} zpráv` : ''}<br/>
    ${sources ? `<strong>Zdroje:</strong> ${escapeHtml(sources)}` : ''}
  `;
}

function updateHeroPlayButton(isPlaying, isAvailable = player.isAudioAvailable()) {
  const btn = document.getElementById('btn-play-briefing');
  const iconEl = document.getElementById('hero-play-icon');
  const labelEl = document.getElementById('hero-play-label');
  const durationEl = document.getElementById('hero-duration');
  const noticeEl = document.getElementById('audio-unavailable-notice');

  btn?.classList.toggle('is-disabled', !isAvailable);
  btn?.classList.toggle('is-playing', Boolean(isPlaying && isAvailable));
  if (noticeEl) noticeEl.hidden = isAvailable;

  const durSec = player.getActiveDurationSec();
  if (durationEl) durationEl.textContent = isAvailable && durSec > 0 ? formatTime(durSec) : 'bez audia';

  if (!isAvailable) {
    if (iconEl) iconEl.innerHTML = PLAY_ICON_SVG;
    if (labelEl) labelEl.textContent = 'Audio zatím není k dispozici';
    return;
  }

  if (iconEl) iconEl.innerHTML = isPlaying ? PAUSE_ICON_SVG : PLAY_ICON_SVG;
  if (labelEl) labelEl.textContent = isPlaying ? 'Pozastavit' : 'Spustit briefing';
}

function highlightActiveChapterCard(chapterId, isPlaying) {
  document.querySelectorAll('.topic-item').forEach((card) => {
    const match = Boolean(chapterId && isPlaying && card.dataset.sectionId === chapterId);
    card.classList.toggle('is-playing-chapter', match);
  });
}

/* ==================== PULL-TO-REFRESH NA ZÁLOŽCE DNES ==================== */

function setupPullToRefresh() {
  const todayPanel = document.getElementById('tab-today');
  const indicator = document.getElementById('ptr-indicator');
  const textEl = document.getElementById('ptr-text');
  if (!todayPanel || !indicator || !textEl) return;

  let startY = 0;
  let pulling = false;
  let pullDistance = 0;
  let isRefreshing = false;
  const TRIGGER_PX = 54;

  todayPanel.addEventListener(
    'touchstart',
    (e) => {
      if (isRefreshing || todayPanel.hidden || window.scrollY > 0) return;
      if (e.touches.length !== 1) return;
      const targetTag = e.target?.tagName;
      if (targetTag === 'INPUT' || targetTag === 'SELECT' || targetTag === 'TEXTAREA') return;
      startY = e.touches[0].clientY;
      pulling = true;
      pullDistance = 0;
    },
    { passive: true }
  );

  todayPanel.addEventListener(
    'touchmove',
    (e) => {
      if (!pulling || isRefreshing) return;
      if (window.scrollY > 0) {
        pulling = false;
        indicator.style.height = '0px';
        indicator.classList.remove('visible', 'ready');
        return;
      }
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0) {
        indicator.style.height = '0px';
        indicator.classList.remove('visible', 'ready');
        return;
      }
      pullDistance = Math.min(76, dy * 0.48);
      indicator.style.height = `${Math.round(pullDistance)}px`;
      indicator.classList.add('visible');
      const ready = pullDistance >= TRIGGER_PX;
      indicator.classList.toggle('ready', ready);
      textEl.textContent = ready ? 'Pusťte pro obnovení' : 'Stáhněte pro obnovení';
    },
    { passive: true }
  );

  const finishPull = async () => {
    if (!pulling) return;
    pulling = false;

    if (pullDistance >= TRIGGER_PX && !isRefreshing) {
      isRefreshing = true;
      indicator.style.height = '44px';
      indicator.classList.add('visible', 'loading');
      indicator.classList.remove('ready');
      textEl.textContent = 'Obnovuji vydání…';

      await Promise.allSettled([
        fetchAndShowLatest({ showFeedback: true }),
        refreshBreakingBanner(),
      ]);

      isRefreshing = false;
      indicator.classList.remove('loading');
    }

    pullDistance = 0;
    indicator.style.height = '0px';
    indicator.classList.remove('visible', 'ready');
  };

  todayPanel.addEventListener('touchend', finishPull, { passive: true });
  todayPanel.addEventListener('touchcancel', finishPull, { passive: true });
}

/* ==================== ZÁLOŽKA ARCHIV (MAX POSLEDNÍCH 5 DNŮ) ==================== */

async function renderArchiveTab() {
  const listEl = document.getElementById('archive-list');
  if (!listEl) return;
  listEl.innerHTML = '<div class="empty-state">Načítám archiv…</div>';

  const entries = (await loadArchiveIndex()).slice(0, 5);
  state.archiveEntries = entries;

  if (!entries.length) {
    listEl.innerHTML = '<div class="empty-state">Zatím zde nejsou žádná starší vydání.</div>';
    return;
  }

  listEl.innerHTML = entries
    .map(
      (entry) => `
      <article class="archive-item">
        <div class="archive-item-top">
          <span class="archive-date">${escapeHtml(formatSpacedCzechDate(entry.date, entry.display_date))}</span>
          <span class="archive-meta">${entry.duration_sec ? formatTime(entry.duration_sec) : ''}</span>
        </div>
        <h3>${escapeHtml(entry.edition_headline || 'Ranní ekonomický přehled')}</h3>
        ${entry.edition_teaser ? `<p>${escapeHtml(entry.edition_teaser)}</p>` : ''}
        <div class="archive-item-actions">
          <button type="button" class="btn-outline" data-open-archive="${escapeHtml(entry.date)}">Číst vydání</button>
          ${entry.has_audio ? `<button type="button" class="btn-solid" data-play-archive="${escapeHtml(entry.date)}">▶ Přehrát audio</button>` : ''}
        </div>
      </article>
    `
    )
    .join('');

  listEl.querySelectorAll('[data-open-archive]').forEach((btn) => {
    btn.addEventListener('click', () => openArchiveEdition(btn.dataset.openArchive, false));
  });

  listEl.querySelectorAll('[data-play-archive]').forEach((btn) => {
    btn.addEventListener('click', () => openArchiveEdition(btn.dataset.playArchive, true));
  });
}

async function openArchiveEdition(dateStr, autoplay) {
  try {
    const edition = await loadArchiveEdition(dateStr);
    const isLatest = state.latestEdition && state.latestEdition.date === edition.date;
    renderEdition(edition, { isArchive: !isLatest });
    switchTab('today');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (autoplay) {
      player.loadEdition(edition, { autoplay: true });
    }
  } catch (err) {
    showToast('Nepodařilo se načíst archivní vydání.');
    console.error(err);
  }
}

/* ==================== NASTAVENÍ: VÝBĚR SLEDOVANÝCH TITULŮ ==================== */

function renderMarketPicker(markets) {
  const container = document.getElementById('market-picker-container');
  if (!container) return;

  const visible = Boolean(state.settings.include_markets_in_visual);
  container.hidden = !visible;
  if (!visible) return;

  const items = Array.isArray(markets?.items) ? markets.items : [];
  if (!items.length) {
    container.innerHTML = '';
    return;
  }

  const groups = Array.isArray(markets?.groups) && markets.groups.length
    ? markets.groups
    : FALLBACK_MARKET_GROUPS;

  const pinnedSet = new Set(
    Array.isArray(state.settings.pinned_markets)
      ? state.settings.pinned_markets
      : DEFAULT_PINNED_MARKETS
  );

  container.innerHTML = groups
    .map((grp) => {
      const grpItems = items.filter((it) => it.group === grp.id);
      if (!grpItems.length) return '';
      const chips = grpItems
        .map((it) => {
          const active = pinnedSet.has(it.id);
          return `<button type="button" class="market-chip ${active ? 'active' : ''}" data-pin-id="${escapeHtml(it.id)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHtml(it.name)}</button>`;
        })
        .join('');
      return `
        <div class="picker-group">
          <div class="picker-group-title">${escapeHtml(grp.label)}</div>
          <div class="market-chips">${chips}</div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-pin-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.pinId;
      const current = new Set(state.settings.pinned_markets || DEFAULT_PINNED_MARKETS);
      if (current.has(id)) {
        current.delete(id);
      } else {
        current.add(id);
      }
      state.settings.pinned_markets = Array.from(current);
      saveUserSettings(state.settings);
      renderMarketPicker(state.currentEdition?.markets);
      if (state.currentEdition) renderMarkets(state.currentEdition.markets);
    });
  });
}

/* ==================== POSUVNÍKY PRIORIT TÉMAT SE ZÁMKY (100 %) ==================== */

function renderTopicWeightsSliders() {
  const container = document.getElementById('topic-weights-list');
  const totalBadge = document.getElementById('weights-total-badge');
  if (!container) return;

  const weights = state.settings.topic_weights || DEFAULT_TOPIC_WEIGHTS;
  const locks = state.settings.topic_locks || DEFAULT_TOPIC_LOCKS;
  const total = TOPIC_ORDER.reduce((sum, k) => sum + (Number(weights[k]) || 0), 0);
  if (totalBadge) totalBadge.textContent = `Celkem: ${total} %`;

  container.innerHTML = TOPIC_ORDER.map((key) => {
    const meta = TOPIC_META[key];
    const val = Number(weights[key]) || 0;
    const isLocked = Boolean(locks[key]);
    const rowClasses = [
      'weight-row',
      val === 0 ? 'is-zero' : '',
      isLocked ? 'is-locked' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return `
      <div class="${rowClasses}" data-topic-key="${escapeHtml(key)}">
        <div class="weight-top">
          <div class="weight-labels">
            <strong>${escapeHtml(meta.label)}</strong>
            <span>${val === 0 ? 'Přeskočí se v textu i v audiu' : escapeHtml(meta.description)}</span>
          </div>
          <div class="weight-controls-right">
            <button
              type="button"
              class="btn-lock-topic ${isLocked ? 'locked' : ''}"
              data-lock-key="${escapeHtml(key)}"
              aria-pressed="${isLocked ? 'true' : 'false'}"
              title="${isLocked ? 'Odemknout téma' : 'Zamknout procento tématu'}"
              aria-label="${isLocked ? `Odemknout ${meta.label}` : `Zamknout ${meta.label}`}"
            >
              ${isLocked ? LOCK_CLOSED_SVG : LOCK_OPEN_SVG}
            </button>
            <span class="weight-value">${val} %</span>
          </div>
        </div>
        <input
          type="range"
          class="weight-slider"
          min="0"
          max="100"
          step="5"
          value="${val}"
          data-weight-key="${escapeHtml(key)}"
          ${isLocked ? 'disabled' : ''}
          aria-label="${escapeHtml(meta.label)} – priorita v procentech"
        />
      </div>
    `;
  }).join('');

  container.querySelectorAll('.btn-lock-topic').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.lockKey;
      state.settings.topic_locks = {
        ...DEFAULT_TOPIC_LOCKS,
        ...state.settings.topic_locks,
        [key]: !state.settings.topic_locks?.[key],
      };
      saveUserSettings(state.settings);
      renderTopicWeightsSliders();
    });
  });

  container.querySelectorAll('.weight-slider').forEach((slider) => {
    slider.addEventListener('input', () => {
      const key = slider.dataset.weightKey;
      const locksNow = state.settings.topic_locks || DEFAULT_TOPIC_LOCKS;
      if (locksNow[key]) return;

      const rawVal = parseInt(slider.value, 10) || 0;
      const maxAllowed = getMaxAllowedWeight(state.settings.topic_weights, locksNow, key);
      const balanced = rebalanceTopicWeights(state.settings.topic_weights, key, Math.min(rawVal, maxAllowed), locksNow);
      state.settings.topic_weights = balanced;

      slider.value = String(balanced[key]);

      TOPIC_ORDER.forEach((k) => {
        const row = container.querySelector(`.weight-row[data-topic-key="${k}"]`);
        if (!row) return;
        const v = balanced[k];
        row.classList.toggle('is-zero', v === 0);
        const valEl = row.querySelector('.weight-value');
        if (valEl) valEl.textContent = `${v} %`;
        const descEl = row.querySelector('.weight-labels span');
        if (descEl) descEl.textContent = v === 0 ? 'Přeskočí se v textu i v audiu' : TOPIC_META[k].description;
        const inputEl = row.querySelector('.weight-slider');
        if (inputEl && k !== key) inputEl.value = String(v);
      });

      const newTotal = TOPIC_ORDER.reduce((sum, k) => sum + balanced[k], 0);
      if (totalBadge) totalBadge.textContent = `Celkem: ${newTotal} %`;
    });

    slider.addEventListener('change', () => {
      saveUserSettings(state.settings);
      if (state.currentEdition) {
        renderSections(state.currentEdition);
      }
      showToast('Priority témat uloženy');
    });
  });
}

/* ==================== AUTOMATICKÉ NATIVNÍ WEB PUSH NOTIFIKACE ==================== */

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function refreshPushUi() {
  const statusEl = document.getElementById('push-status-line');
  const enableBtn = document.getElementById('btn-enable-push');
  const disableBtn = document.getElementById('btn-disable-push');

  if (!statusEl || !enableBtn) return;

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    statusEl.textContent = 'Tento prohlížeč nepodporuje notifikace (na iOS přidejte aplikaci na plochu).';
    statusEl.classList.remove('is-active');
    enableBtn.hidden = false;
    enableBtn.disabled = true;
    if (disableBtn) disableBtn.hidden = true;
    return;
  }

  try {
    const reg = state.swRegistration || (await navigator.serviceWorker.ready);
    state.swRegistration = reg;
    const existing = await reg.pushManager.getSubscription();

    if (existing) {
      statusEl.textContent = '✓ Ranní notifikace jsou aktivní';
      statusEl.classList.add('is-active');
      enableBtn.hidden = true;
      if (disableBtn) disableBtn.hidden = false;
    } else {
      const perm = Notification.permission;
      statusEl.textContent =
        perm === 'denied'
          ? 'Notifikace jsou v prohlížeči zablokovány (povolte je v nastavení webu).'
          : 'Notifikace zatím nejsou zapnuté.';
      statusEl.classList.remove('is-active');
      enableBtn.hidden = false;
      enableBtn.disabled = false;
      enableBtn.textContent = 'Povolit ranní notifikace';
      if (disableBtn) disableBtn.hidden = true;
    }
  } catch (err) {
    console.warn('Chyba zjišťování stavu Web Push:', err);
    statusEl.textContent = 'Nepodařilo se ověřit stav notifikací.';
    statusEl.classList.remove('is-active');
  }
}

async function enableWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    showToast('Prohlížeč nepodporuje Web Push notifikace.');
    return;
  }

  const vapidKey = (state.serverVapidPublicKey || '').trim();
  if (!vapidKey) {
    showToast('Notifikace se zatím aktivují – zkuste to za chvíli znovu.');
    return;
  }

  const enableBtn = document.getElementById('btn-enable-push');
  if (enableBtn) {
    enableBtn.disabled = true;
    enableBtn.textContent = 'Aktivuji notifikace…';
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      showToast('Oprávnění pro notifikace nebylo uděleno.');
      await refreshPushUi();
      return;
    }

    const reg = state.swRegistration || (await navigator.serviceWorker.ready);
    state.swRegistration = reg;

    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey),
      });
    }

    await registerPushSubscription(state.pushRegistryUrl, subscription.toJSON());
    await refreshPushUi();
    showToast('Ranní notifikace jsou aktivní');
  } catch (err) {
    console.error('Chyba aktivace Web Push:', err);
    await refreshPushUi();
    showToast('Aktivace notifikací se nepodařila – zkuste to znovu.');
  }
}

async function disableWebPush() {
  const disableBtn = document.getElementById('btn-disable-push');
  if (disableBtn) {
    disableBtn.disabled = true;
    disableBtn.textContent = 'Vypínám…';
  }

  try {
    const reg = state.swRegistration || (await navigator.serviceWorker.ready);
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      const subJson = existing.toJSON();
      try {
        await unregisterPushSubscription(state.pushRegistryUrl, subJson);
      } catch (err) {
        console.warn('Odhlášení v registru selhalo (odhlásím lokálně):', err);
      }
      await existing.unsubscribe();
    }
    await refreshPushUi();
    showToast('Ranní notifikace byly vypnuty');
  } catch (err) {
    console.error('Chyba při vypnutí notifikací:', err);
    showToast('Nepodařilo se vypnout notifikace.');
  } finally {
    if (disableBtn) {
      disableBtn.disabled = false;
      disableBtn.textContent = 'Vypnout notifikace';
    }
  }
}

/* ==================== ZÁLOŽKA NASTAVENÍ ==================== */

function renderVoiceList() {
  const container = document.getElementById('voice-list');
  if (!container) return;
  const selectedId = state.settings.voice;

  container.innerHTML = VOICE_PRESETS.map((preset) => {
    const isSelected = preset.id === selectedId;
    const isPlayingSample = state.activeSampleId === preset.id;
    return `
      <div class="voice-row ${isSelected ? 'selected' : ''}" data-voice="${escapeHtml(preset.id)}">
        <label class="voice-radio">
          <input type="radio" name="voice" value="${escapeHtml(preset.id)}" ${isSelected ? 'checked' : ''} />
          <div>
            <strong>${escapeHtml(preset.label)}</strong>
            <span>${escapeHtml(preset.meta)}</span>
          </div>
        </label>
        <button type="button" class="btn-sample ${isPlayingSample ? 'is-playing' : ''}" data-sample="${escapeHtml(preset.id)}">
          ${isPlayingSample ? '■ Stop' : '▶ Ukázka'}
        </button>
      </div>
    `;
  }).join('');

  container.querySelectorAll('input[type="radio"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const nextVoice = radio.value;
      state.settings.voice = nextVoice;
      saveUserSettings(state.settings);
      renderVoiceList();
      player.switchVoice(nextVoice, { notifyParent: false });
      updateHeroPlayButton(player.isPlaying(), player.isAudioAvailable());
    });
  });

  container.querySelectorAll('[data-sample]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      player.playVoiceSample(btn.dataset.sample);
    });
  });
}

function renderSettingsUi() {
  const s = state.settings;

  document.querySelectorAll('#theme-control button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === s.theme);
  });

  renderVoiceList();
  renderTopicWeightsSliders();

  document.querySelectorAll('#speed-control button').forEach((btn) => {
    const rate = parseFloat(btn.dataset.rate);
    btn.classList.toggle('active', Math.abs(rate - s.playback_rate) < 0.01);
  });

  document.querySelectorAll('#length-control button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.length === s.briefing_length);
  });

  const marketsToggle = document.getElementById('toggle-markets-visual');
  if (marketsToggle) marketsToggle.checked = Boolean(s.include_markets_in_visual);
  renderMarketPicker(state.currentEdition?.markets);
}

function setThemeChoice(themeChoice) {
  state.settings.theme = themeChoice;
  saveUserSettings(state.settings);
  applyTheme(themeChoice);
  renderSettingsUi();
}

async function installAppToHomeScreen() {
  const hintEl = document.getElementById('install-hint');
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  if (isStandalone) {
    showToast('Aplikace je už přidaná na ploše');
    return;
  }

  if (state.deferredInstallPrompt) {
    try {
      state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      if (choice?.outcome === 'accepted') {
        showToast('Aplikace byla přidána na plochu');
        if (hintEl) hintEl.hidden = true;
      }
      return;
    } catch {
      // fallback na stručný návod níže
    }
  }

  const isIos = /iPad|iPhone|iPod/i.test(navigator.userAgent);
  const guide = isIos
    ? 'Na iPhonu klepněte v Safari dole na ikonu Sdílet (čtvereček se šipkou nahoru) a vyberte „Přidat na plochu“.'
    : 'V menu prohlížeče (⋮ vpravo nahoře) zvolte „Přidat na plochu“ nebo „Instalovat aplikaci“.';

  if (hintEl) {
    hintEl.textContent = guide;
    hintEl.hidden = false;
  }
  showToast('Zobrazen postup pro přidání na plochu');
}

async function shareApp() {
  if (navigator.share) {
    try {
      await navigator.share({
        title: 'Přehled HN',
        text: 'Ranní ekonomický a realitní briefing každé ráno v 7:00 zdarma:',
        url: APP_PUBLIC_URL,
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(APP_PUBLIC_URL);
    showToast('Odkaz na aplikaci zkopírován do schránky');
  } catch {
    showToast(`Odkaz: ${APP_PUBLIC_URL}`);
  }
}

function bindSettingsEvents() {
  document.querySelectorAll('#theme-control button').forEach((btn) => {
    btn.addEventListener('click', () => setThemeChoice(btn.dataset.themeChoice));
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.settings.theme === 'system') {
      applyTheme('system');
    }
  });

  document.querySelectorAll('#speed-control button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rate = parseFloat(btn.dataset.rate);
      player.setPlaybackRate(rate);
    });
  });

  document.querySelectorAll('#length-control button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.briefing_length = btn.dataset.length;
      saveUserSettings(state.settings);
      renderSettingsUi();
      showToast('Délka briefingu uložena');
    });
  });

  document.getElementById('btn-weights-equal')?.addEventListener('click', () => {
    state.settings.topic_locks = { ...DEFAULT_TOPIC_LOCKS };
    state.settings.topic_weights = {
      nemovitosti_stavba: 20,
      makro_politika: 20,
      byznys_firmy: 20,
      investice_trhy: 20,
      tech_ai: 20,
    };
    saveUserSettings(state.settings);
    renderTopicWeightsSliders();
    if (state.currentEdition) renderSections(state.currentEdition);
    showToast('Vše odemčeno a vyrovnáno na 20 %');
  });

  document.getElementById('toggle-markets-visual')?.addEventListener('change', (e) => {
    state.settings.include_markets_in_visual = e.currentTarget.checked;
    saveUserSettings(state.settings);
    renderMarketPicker(state.currentEdition?.markets);
    if (state.currentEdition) {
      renderMarkets(state.currentEdition.markets);
      renderNotableMovers(state.currentEdition.markets);
    }
    showToast(e.currentTarget.checked ? 'Kurzy zobrazeny' : 'Kurzy skryty');
  });

  document.getElementById('btn-enable-push')?.addEventListener('click', () => enableWebPush());
  document.getElementById('btn-disable-push')?.addEventListener('click', () => disableWebPush());
  document.getElementById('btn-install-app')?.addEventListener('click', () => installAppToHomeScreen());
  document.getElementById('btn-share-app')?.addEventListener('click', () => shareApp());
}

function bindModalEvents() {
  document.getElementById('btn-open-opportunity')?.addEventListener('click', () => openOpportunityModal());

  document.querySelectorAll('#chart-range-tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeChartDays = Number(btn.dataset.days) || 30;
      renderChartModalContent();
    });
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModalById(btn.dataset.closeModal));
  });

  document.querySelectorAll('.sheet-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModalById(backdrop.id);
    });
  });

  document.getElementById('btn-gen-open-today')?.addEventListener('click', () => {
    closeModalById('generate-modal');
    if (state.latestEdition) {
      renderEdition(state.latestEdition, { isArchive: false });
    }
    switchTab('today');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.getElementById('btn-copy-gen-error')?.addEventListener('click', async () => {
    if (!lastGenErrorReport) return;
    try {
      await navigator.clipboard.writeText(lastGenErrorReport);
      showToast('Diagnostika zkopírována do schránky');
    } catch {
      showToast('Nepodařilo se zkopírovat – označte text v okně');
    }
  });

  document.getElementById('btn-coach-skip')?.addEventListener('click', () => closeCoach({ returnToToday: true }));
  document.getElementById('btn-coach-prev')?.addEventListener('click', () => {
    if (coachStepIndex > 0) showCoachStep(coachStepIndex - 1);
  });
  document.getElementById('btn-coach-next')?.addEventListener('click', () => {
    if (coachStepIndex < COACH_STEPS.length - 1) {
      showCoachStep(coachStepIndex + 1);
    } else {
      closeCoach({ returnToToday: false });
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModalById('chart-modal');
      closeModalById('opportunity-modal');
      closeModalById('generate-modal');
      if (coachOpen) closeCoach({ returnToToday: false });
    }
  });
}

/* ==================== NAVIGACE & SERVICE WORKER ==================== */

function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    const active = panel.id === `tab-${tabName}`;
    panel.hidden = !active;
    panel.classList.toggle('active', active);
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (tabName === 'archive') {
    updateMissingTodayBanners();
    renderArchiveTab();
  } else if (tabName === 'settings') {
    refreshPushUi();
    renderMarketPicker(state.currentEdition?.markets);
  }
}

async function fetchAndShowLatest({ showFeedback = false } = {}) {
  try {
    const edition = await loadLatestEdition();
    state.latestEdition = edition;
    renderEdition(edition, { isArchive: false });
    updateMissingTodayBanners();
    if (showFeedback) showToast(`Načteno vydání ${edition.display_date}`);
  } catch (err) {
    console.error(err);
    const heroDateEl = document.getElementById('hero-date');
    if (heroDateEl) heroDateEl.textContent = 'Chyba načítání';
    updateHeroPlayButton(false, false);
    updateMissingTodayBanners();
  }
}

function registerPwaSupport() {
  if ('serviceWorker' in navigator) {
    let reloadedForSw = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadedForSw) return;
      reloadedForSw = true;
      window.location.reload();
    });

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        state.swRegistration = reg;
        reg.update().catch(() => {});
        refreshPushUi();
      })
      .catch((err) => {
        console.warn('Service Worker registrace selhala:', err);
      });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.swRegistration) {
        state.swRegistration.update().catch(() => {});
      }
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
  });
}

function init() {
  applyTheme(state.settings.theme);

  player = new BriefingPlayer({
    getSettings: () => state.settings,
    onRateChange: (rate) => {
      state.settings.playback_rate = rate;
      saveUserSettings(state.settings);
      renderSettingsUi();
    },
    onVoiceChange: (voiceId) => {
      state.settings.voice = voiceId;
      saveUserSettings(state.settings);
      renderVoiceList();
      updateHeroPlayButton(player.isPlaying(), player.isAudioAvailable());
    },
    onChapterChange: (chapter) => {
      state.activeChapterId = chapter ? chapter.id : null;
      highlightActiveChapterCard(state.activeChapterId, player.isPlaying());
    },
    onPlaybackStateChange: (playing) => {
      updateHeroPlayButton(playing, player.isAudioAvailable());
      highlightActiveChapterCard(state.activeChapterId, playing);
    },
    onAvailabilityChange: (available) => {
      updateHeroPlayButton(player.isPlaying(), available);
    },
    onSampleStateChange: (sampleId) => {
      state.activeSampleId = sampleId;
      renderVoiceList();
    },
    onToast: showToast,
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('btn-play-briefing')?.addEventListener('click', () => {
    player.togglePlay();
  });

  document.getElementById('btn-back-latest')?.addEventListener('click', () => {
    if (state.latestEdition) {
      renderEdition(state.latestEdition, { isArchive: false });
    }
  });

  document.querySelectorAll('[data-trigger-briefing]').forEach((btn) => {
    btn.addEventListener('click', () => startManualGeneration());
  });

  document.getElementById('btn-close-breaking')?.addEventListener('click', () => {
    const banner = document.getElementById('breaking-banner');
    if (banner) banner.hidden = true;
    if (state.activeBreakingId) {
      try {
        localStorage.setItem(DISMISSED_BREAKING_KEY, state.activeBreakingId);
      } catch {
        // ignore
      }
    }
  });

  renderSettingsUi();
  bindSettingsEvents();
  bindModalEvents();
  setupPullToRefresh();
  registerPwaSupport();

  loadPushConfig().then((cfg) => {
    state.serverVapidPublicKey = cfg.vapid_public_key || '';
    state.pushRegistryUrl = cfg.registry_url || DEFAULT_PUSH_REGISTRY_URL;
    refreshPushUi();
  });

  fetchAndShowLatest().finally(() => {
    setTimeout(() => maybeShowCoach(), 260);
  });
  refreshBreakingBanner();
}

init();
