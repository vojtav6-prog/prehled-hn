/**
 * Hlavní řadič PWA aplikace Přehled HN.
 * - Oprava zamrzání (defenzivní vazba událostí, Network-First SW + čistý controllerchange)
 * - Procentuální priority témat (posuvníky do 100 %, 0 % se přeskočí)
 * - Nativní Web Push notifikace (PushSubscription ke sdílení pro rodinu)
 * - Archiv omezený na posledních 5 dnů
 */

import {
  DEFAULT_PUSH_REGISTRY_URL,
  loadArchiveEdition,
  loadArchiveIndex,
  loadLatestEdition,
  loadPushConfig,
  registerPushSubscription,
  unregisterPushSubscription,
} from './data.js';
import { BriefingPlayer, formatTime } from './player.js';
import {
  DEFAULT_TOPIC_WEIGHTS,
  TOPIC_META,
  TOPIC_ORDER,
  VOICE_PRESETS,
  applyTheme,
  buildShareConfigUrl,
  downloadSettingsJson,
  importShareConfigFromUrl,
  loadUserSettings,
  rebalanceTopicWeights,
  resetUserSettings,
  resolveTheme,
  saveUserSettings,
  serializeSettingsForGitHub,
} from './settings.js';

const PLAY_ICON_SVG = '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
const PAUSE_ICON_SVG = '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

const MOON_SVG = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
const SUN_SVG = '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>';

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

function updateThemeIcon() {
  const svg = document.getElementById('theme-toggle-svg');
  if (!svg) return;
  const resolved = resolveTheme(state.settings.theme);
  svg.innerHTML = resolved === 'dark' ? SUN_SVG : MOON_SVG;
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
  if (heroDateEl) heroDateEl.textContent = formattedDate;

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

  // Filtrujeme témata s 0 % a seřadíme sestupně podle uživatelské procentuální priority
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
  if (labelEl) labelEl.textContent = isPlaying ? 'Pozastavit briefing' : 'Spustit briefing';
}

function highlightActiveChapterCard(chapterId, isPlaying) {
  document.querySelectorAll('.topic-item').forEach((card) => {
    const match = Boolean(chapterId && isPlaying && card.dataset.sectionId === chapterId);
    card.classList.toggle('is-playing-chapter', match);
  });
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

/* ==================== PROCENTUÁLNÍ POSUVNÍKY TÉMAT (100 %) ==================== */

function renderTopicWeightsSliders() {
  const container = document.getElementById('topic-weights-list');
  const totalBadge = document.getElementById('weights-total-badge');
  if (!container) return;

  const weights = state.settings.topic_weights || DEFAULT_TOPIC_WEIGHTS;
  const total = TOPIC_ORDER.reduce((sum, k) => sum + (Number(weights[k]) || 0), 0);
  if (totalBadge) totalBadge.textContent = `Celkem: ${total} %`;

  container.innerHTML = TOPIC_ORDER.map((key) => {
    const meta = TOPIC_META[key];
    const val = Number(weights[key]) || 0;
    const mutedCls = val === 0 ? 'is-zero' : '';
    return `
      <div class="weight-row ${mutedCls}" data-topic-key="${escapeHtml(key)}">
        <div class="weight-top">
          <div class="weight-labels">
            <strong>${escapeHtml(meta.label)}</strong>
            <span>${val === 0 ? 'Přeskočí se v textu i v audiu' : escapeHtml(meta.description)}</span>
          </div>
          <span class="weight-value">${val} %</span>
        </div>
        <input
          type="range"
          class="weight-slider"
          min="0"
          max="100"
          step="5"
          value="${val}"
          data-weight-key="${escapeHtml(key)}"
          aria-label="${escapeHtml(meta.label)} – priorita v procentech"
        />
      </div>
    `;
  }).join('');

  container.querySelectorAll('.weight-slider').forEach((slider) => {
    slider.addEventListener('input', () => {
      const key = slider.dataset.weightKey;
      const nextVal = parseInt(slider.value, 10) || 0;
      const balanced = rebalanceTopicWeights(state.settings.topic_weights, key, nextVal);
      state.settings.topic_weights = balanced;

      // Aktualizujeme hodnoty bez přestavění DOM během tažení prstem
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
      showToast('Priority témat uloženy (100 %)');
    });
  });
}

/* ==================== NATIVNÍ WEB PUSH NOTIFIKACE ==================== */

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

function getEffectiveVapidPublicKey() {
  return (state.settings.vapid_public_key_manual || state.serverVapidPublicKey || '').trim();
}

async function refreshPushUi() {
  const statusEl = document.getElementById('push-status-line');
  const enableBtn = document.getElementById('btn-enable-push');
  const disableBtn = document.getElementById('btn-disable-push');

  if (!statusEl || !enableBtn) return;

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    statusEl.textContent = 'Tento prohlížeč nepodporuje Web Push (na iOS nejprve přidejte aplikaci na plochu).';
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
          : 'Ranní notifikace nejsou zapnuté.';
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

  const vapidKey = getEffectiveVapidPublicKey();
  if (!vapidKey) {
    const details = document.getElementById('vapid-manual-details');
    if (details) details.open = true;
    showToast('Chybí VAPID_PUBLIC_KEY v GitHub Secrets (nebo zadejte klíč v Pokročilé).');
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
    showToast('Aktivace notifikací se nepodařila – zkuste to prosím znovu.');
  }
}

async function disableWebPush() {
  const disableBtn = document.getElementById('btn-disable-push');
  if (disableBtn) {
    disableBtn.disabled = true;
    disableBtn.textContent = 'Odhlašuji…';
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
    showToast('Ranní notifikace byly odhlášeny');
  } catch (err) {
    console.error('Chyba při odhlášení notifikací:', err);
    showToast('Nepodařilo se odhlásit notifikace.');
  } finally {
    if (disableBtn) {
      disableBtn.disabled = false;
      disableBtn.textContent = 'Odhlásit notifikace';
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
  updateThemeIcon();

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

  const vapidInput = document.getElementById('input-vapid-public');
  if (vapidInput) vapidInput.value = s.vapid_public_key_manual || '';
}

function setThemeChoice(themeChoice) {
  state.settings.theme = themeChoice;
  saveUserSettings(state.settings);
  applyTheme(themeChoice);
  renderSettingsUi();
}

function bindSettingsEvents() {
  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    const currentResolved = resolveTheme(state.settings.theme);
    const next = currentResolved === 'dark' ? 'light' : 'dark';
    setThemeChoice(next);
  });

  document.querySelectorAll('#theme-control button').forEach((btn) => {
    btn.addEventListener('click', () => setThemeChoice(btn.dataset.themeChoice));
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.settings.theme === 'system') {
      applyTheme('system');
      updateThemeIcon();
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

  document.getElementById('btn-weights-default')?.addEventListener('click', () => {
    state.settings.topic_weights = { ...DEFAULT_TOPIC_WEIGHTS };
    saveUserSettings(state.settings);
    renderTopicWeightsSliders();
    if (state.currentEdition) renderSections(state.currentEdition);
    showToast('Obnoveno výchozí rozložení priorit');
  });

  document.getElementById('btn-weights-equal')?.addEventListener('click', () => {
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
    showToast('Všechna témata vyrovnána po 20 %');
  });

  document.getElementById('toggle-markets-visual')?.addEventListener('change', (e) => {
    state.settings.include_markets_in_visual = e.currentTarget.checked;
    saveUserSettings(state.settings);
    if (state.currentEdition) renderMarkets(state.currentEdition.markets);
    showToast(e.currentTarget.checked ? 'Kurzy zobrazeny' : 'Kurzy skryty');
  });

  document.getElementById('btn-enable-push')?.addEventListener('click', () => enableWebPush());
  document.getElementById('btn-disable-push')?.addEventListener('click', () => disableWebPush());

  document.getElementById('input-vapid-public')?.addEventListener('input', (e) => {
    state.settings.vapid_public_key_manual = e.currentTarget.value.trim();
    saveUserSettings(state.settings);
  });

  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    downloadSettingsJson(state.settings);
    showToast('Soubor settings.json stažen');
  });

  document.getElementById('btn-copy-json')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(serializeSettingsForGitHub(state.settings));
      showToast('JSON konfigurace zkopírována');
    } catch {
      showToast('Kopírování selhalo – použijte stažení souboru.');
    }
  });

  document.getElementById('btn-share-config')?.addEventListener('click', async () => {
    const shareUrl = buildShareConfigUrl(state.settings);
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Přehled HN – moje nastavení',
          text: 'Nastavení priorit témat a hlasu pro Přehled HN:',
          url: shareUrl,
        });
        return;
      } catch {
        // Uživatel zavřel dialog sdílení -> zkusíme schránku
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Odkaz s konfigurací zkopírován pro sdílení');
    } catch {
      showToast('Sdílení se nepodařilo.');
    }
  });

  document.getElementById('btn-reset-settings')?.addEventListener('click', () => {
    state.settings = resetUserSettings();
    applyTheme(state.settings.theme);
    player.setPlaybackRate(state.settings.playback_rate);
    player.switchVoice(state.settings.voice, { notifyParent: false });
    renderSettingsUi();
    if (state.currentEdition) {
      renderMarkets(state.currentEdition.markets);
      renderSections(state.currentEdition);
    }
    showToast('Výchozí nastavení obnoveno');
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
      // Čisté znovunačtení při převzetí kontroly novým Service Workerem (prevence zamrzlé staré verze)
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

  const installBtn = document.getElementById('btn-install-pwa');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (installBtn) installBtn.hidden = false;
  });

  installBtn?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    installBtn.hidden = true;
  });
}

function init() {
  // Případný import sdíleného nastavení z odkazu (?cfg=...)
  const imported = importShareConfigFromUrl(state.settings);
  if (imported) {
    state.settings = imported;
    saveUserSettings(state.settings);
  }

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

  // Okamžité navázání všech interaktivních prvků PŘED síťovým načítáním (UI nikdy nezamrzne)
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
  });

  renderSettingsUi();
  bindSettingsEvents();
  registerPwaSupport();

  if (imported) {
    showToast('Sdílené nastavení bylo úspěšně načteno');
  }

  loadPushConfig().then((cfg) => {
    state.serverVapidPublicKey = cfg.vapid_public_key || '';
    state.pushRegistryUrl = cfg.registry_url || DEFAULT_PUSH_REGISTRY_URL;
    refreshPushUi();
  });

  fetchAndShowLatest();
}

init();
