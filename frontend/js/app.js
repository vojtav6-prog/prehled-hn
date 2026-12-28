/**
 * Hlavní řadič PWA aplikace Přehled HN.
 * - Dominantní centrované tlačítko Přehrát + Pull-to-Refresh na záložce Dnes
 * - Nenásilný proužek akutních zpráv (Breaking News do 12 h)
 * - Posuvníky priorit témat se zámky (do 100 %) a tlačítkem Vyrovnané rozložení
 * - Čisté automatické Web Push notifikace a sdílení aplikace na jedno kliknutí
 */

import {
  DEFAULT_PUSH_REGISTRY_URL,
  loadArchiveEdition,
  loadArchiveIndex,
  loadBreakingState,
  loadLatestEdition,
  loadPushConfig,
  registerPushSubscription,
  unregisterPushSubscription,
} from './data.js';
import { BriefingPlayer, formatTime } from './player.js';
import {
  APP_PUBLIC_URL,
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

const PLAY_ICON_SVG = '<svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
const PAUSE_ICON_SVG = '<svg width="40" height="40" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

const LOCK_CLOSED_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
const LOCK_OPEN_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';

const BREAKING_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const DISMISSED_BREAKING_KEY = 'prehled_hn_dismissed_breaking_id';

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
};

let player;
let toastTimer = null;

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
  return Number(val).toLocaleString('cs-CZ', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/* ==================== BREAKING NEWS PROUŽEK (DO 12 HODIN) ==================== */

async function refreshBreakingBanner() {
  const banner = document.getElementById('breaking-banner');
  const titleEl = document.getElementById('breaking-title');
  const summaryEl = document.getElementById('breaking-summary');
  if (!banner || !titleEl || !summaryEl) return;

  const data = await loadBreakingState();
  const alert = data?.latest_alert;
  if (!alert || !alert.title || !alert.published_at) {
    banner.hidden = true;
    return;
  }

  const publishedMs = Date.parse(alert.published_at);
  if (Number.isNaN(publishedMs) || Date.now() - publishedMs > BREAKING_MAX_AGE_MS) {
    banner.hidden = true;
    return;
  }

  const dismissedId = localStorage.getItem(DISMISSED_BREAKING_KEY) || '';
  if (alert.id && dismissedId === alert.id) {
    banner.hidden = true;
    return;
  }

  state.activeBreakingId = alert.id || alert.published_at;
  titleEl.textContent = alert.title;
  summaryEl.textContent = alert.summary ? ` ${alert.summary}` : '';
  banner.hidden = false;
}

/* ==================== VYKRESLOVÁNÍ ZÁLOŽKY DNES ==================== */

function renderEdition(edition, { isArchive = false } = {}) {
  state.currentEdition = edition;
  state.isViewingArchive = isArchive;

  const banner = document.getElementById('archive-banner');
  const bannerText = document.getElementById('archive-banner-text');
  const formattedDate = formatSpacedCzechDate(edition.date, edition.display_date);

  if (banner && bannerText) {
    banner.hidden = !isArchive;
    if (isArchive) {
      bannerText.textContent = `Archivní vydání · ${formattedDate}`;
    }
  }

  const heroDateEl = document.getElementById('hero-date');
  const heroTimeEl = document.getElementById('hero-time');
  if (heroDateEl) heroDateEl.textContent = formattedDate;
  if (heroTimeEl) heroTimeEl.textContent = formatReleaseTime(edition.generated_at);

  renderMarkets(edition.markets);
  renderSections(edition);
  renderFooter(edition);

  player.loadEdition(edition);
  updateHeroPlayButton(player.isPlaying(), player.isAudioAvailable());
}

function renderMarkets(markets) {
  const card = document.getElementById('markets-card');
  if (!card) return;
  if (!state.settings.include_markets_in_visual || !markets) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  const asOfEl = document.getElementById('markets-asof');
  if (asOfEl) asOfEl.textContent = `ČNB ${markets.cnb_date || ''} · BCPP`;

  const currenciesGrid = document.getElementById('currencies-grid');
  if (currenciesGrid) {
    const currencies = Array.isArray(markets.currencies) ? markets.currencies : [];
    currenciesGrid.innerHTML = currencies.length
      ? currencies
          .map((c) => {
            const delta = formatDelta(c.change_pct);
            return `
              <div class="ticker-cell">
                <div class="ticker-top">
                  <span class="ticker-name">${escapeHtml(c.code)}</span>
                  <span class="ticker-delta ${delta.cls}">${delta.text}</span>
                </div>
                <div class="ticker-value">${formatNumberCz(c.rate, 2)}<span class="ticker-unit">Kč</span></div>
              </div>
            `;
          })
          .join('')
      : '<div class="empty-state">Kurzy měn nejsou dočasně dostupné.</div>';
  }

  const stocksGrid = document.getElementById('stocks-grid');
  if (stocksGrid) {
    const stocks = Array.isArray(markets.stocks) ? markets.stocks : [];
    stocksGrid.innerHTML = stocks.length
      ? stocks
          .map((s) => {
            const delta = formatDelta(s.change_pct);
            const unit = s.currency === 'EUR' ? '€' : 'Kč';
            const priceTxt = s.price !== null && s.price !== undefined ? formatNumberCz(s.price, 1) : 'N/A';
            return `
              <div class="ticker-cell">
                <div class="ticker-top">
                  <span class="ticker-name" title="${escapeHtml(s.symbol)}">${escapeHtml(s.name)}</span>
                  <span class="ticker-delta ${delta.cls}">${delta.text}</span>
                </div>
                <div class="ticker-value">${priceTxt}${s.price !== null && s.price !== undefined ? `<span class="ticker-unit">${unit}</span>` : ''}</div>
              </div>
            `;
          })
          .join('')
      : '<div class="empty-state">Data burzy nejsou dočasně dostupná.</div>';
  }
}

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

      // Okamžité omezení taženého posuvníku na maximální dostupný zbytek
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

  // Vyrovnané rozložení: odemkne všechny zámky a nastaví všech 5 témat na 20 %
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
    if (state.currentEdition) renderMarkets(state.currentEdition.markets);
    showToast(e.currentTarget.checked ? 'Kurzy zobrazeny' : 'Kurzy skryty');
  });

  document.getElementById('btn-enable-push')?.addEventListener('click', () => enableWebPush());
  document.getElementById('btn-disable-push')?.addEventListener('click', () => disableWebPush());
  document.getElementById('btn-install-app')?.addEventListener('click', () => installAppToHomeScreen());
  document.getElementById('btn-share-app')?.addEventListener('click', () => shareApp());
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
    renderArchiveTab();
  } else if (tabName === 'settings') {
    refreshPushUi();
  }
}

async function fetchAndShowLatest({ showFeedback = false } = {}) {
  const refreshBtn = document.getElementById('btn-refresh');
  refreshBtn?.classList.add('spinning');
  try {
    const edition = await loadLatestEdition();
    state.latestEdition = edition;
    renderEdition(edition, { isArchive: false });
    if (showFeedback) showToast(`Načteno vydání ${edition.display_date}`);
  } catch (err) {
    console.error(err);
    const heroDateEl = document.getElementById('hero-date');
    if (heroDateEl) heroDateEl.textContent = 'Chyba načítání';
    updateHeroPlayButton(false, false);
  } finally {
    refreshBtn?.classList.remove('spinning');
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

  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    fetchAndShowLatest({ showFeedback: true });
    refreshBreakingBanner();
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
  setupPullToRefresh();
  registerPwaSupport();

  loadPushConfig().then((cfg) => {
    state.serverVapidPublicKey = cfg.vapid_public_key || '';
    state.pushRegistryUrl = cfg.registry_url || DEFAULT_PUSH_REGISTRY_URL;
    refreshPushUi();
  });

  fetchAndShowLatest();
  refreshBreakingBanner();
}

init();
