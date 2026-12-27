/**
 * Hlavní řadič PWA aplikace Přehled HN.
 */

import { loadArchiveEdition, loadArchiveIndex, loadLatestEdition } from './data.js';
import { BriefingPlayer, formatTime } from './player.js';
import {
  downloadSettingsJson,
  loadUserSettings,
  resetUserSettings,
  saveUserSettings,
  serializeSettingsForGitHub,
} from './settings.js';

const PLAY_ICON_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
const PAUSE_ICON_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

const state = {
  settings: loadUserSettings(),
  latestEdition: null,
  currentEdition: null,
  isViewingArchive: false,
  archiveEntries: [],
  expandedAll: false,
  activeChapterId: null,
  deferredInstallPrompt: null,
};

let player;
let toastTimer = null;

function showToast(message) {
  const el = document.getElementById('toast');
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

/* ==================== VYKRESLOVÁNÍ ZÁLOŽKY DNES ==================== */

function renderEdition(edition, { isArchive = false } = {}) {
  state.currentEdition = edition;
  state.isViewingArchive = isArchive;

  const banner = document.getElementById('archive-banner');
  const bannerText = document.getElementById('archive-banner-text');
  if (isArchive) {
    banner.hidden = false;
    bannerText.textContent = `Archivní vydání z ${edition.display_date || edition.date}`;
  } else {
    banner.hidden = true;
  }

  document.getElementById('edition-date').textContent = edition.display_date || edition.date || 'Dnes';
  const durSec = Number(edition.audio?.duration_sec) || 0;
  document.getElementById('edition-duration').textContent = durSec
    ? `Poslech ${formatTime(durSec)}`
    : '~5 min';
  document.getElementById('edition-voice').textContent =
    edition.audio?.voice_label || 'Antonín (mužský)';
  document.getElementById('edition-headline').textContent =
    edition.edition_headline || 'Ranní ekonomický přehled';
  document.getElementById('edition-teaser').textContent = edition.edition_teaser || '';

  renderMarkets(edition.markets);
  renderSections(edition);
  renderFooter(edition);

  player.loadEdition(edition);
  updateHeroPlayButton(player.isPlaying());
}

function renderMarkets(markets) {
  const card = document.getElementById('markets-card');
  if (!state.settings.include_markets_in_visual || !markets) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  const asOfEl = document.getElementById('markets-asof');
  asOfEl.textContent = `ČNB (${markets.cnb_date || 'aktuální'}) · Pražská burza`;

  const currenciesGrid = document.getElementById('currencies-grid');
  const currencies = Array.isArray(markets.currencies) ? markets.currencies : [];
  currenciesGrid.innerHTML = currencies.length
    ? currencies
        .map((c) => {
          const delta = formatDelta(c.change_pct);
          return `
            <div class="ticker-tile">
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

  const stocksGrid = document.getElementById('stocks-grid');
  const stocks = Array.isArray(markets.stocks) ? markets.stocks : [];
  stocksGrid.innerHTML = stocks.length
    ? stocks
        .map((s) => {
          const delta = formatDelta(s.change_pct);
          const unit = s.currency === 'EUR' ? '€' : 'Kč';
          const priceTxt = s.price !== null && s.price !== undefined ? formatNumberCz(s.price, 1) : 'N/A';
          return `
            <div class="ticker-tile">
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

function renderSections(edition) {
  const container = document.getElementById('sections-list');
  const chapters = edition.audio?.chapters || [];
  const chapterIds = new Set(chapters.map((c) => c.id));
  const sections = Array.isArray(edition.sections) ? edition.sections : [];

  const visibleSections = sections.filter((sec) => {
    const cfg = state.settings.sections?.[sec.id];
    return cfg ? Boolean(cfg.visual) : true;
  });

  if (!visibleSections.length) {
    container.innerHTML =
      '<div class="empty-state">V Nastavení máte vypnuty všechny textové kategorie. Zapněte alespoň jednu v záložce Nastavení.</div>';
    return;
  }

  container.innerHTML = visibleSections
    .map((sec, index) => {
      const cfg = state.settings.sections?.[sec.id];
      const audioAllowed = cfg ? Boolean(cfg.audio) : true;
      const hasChapter = chapterIds.has(sec.id);
      const isPlayingHere = state.activeChapterId === sec.id && player.isPlaying();
      const openClass = state.expandedAll || index === 0 ? 'open' : '';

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

      const jumpButton =
        hasChapter && audioAllowed
          ? `<button type="button" class="btn-jump-chapter" data-jump-chapter="${escapeHtml(sec.id)}">▶ Přehrát od této sekce</button>`
          : `<span class="topic-muted-pill">${audioAllowed ? 'Není v audiu tohoto vydání' : 'Vypnuto v audiu (Nastavení)'}</span>`;

      return `
        <article class="topic-card ${openClass} ${isPlayingHere ? 'is-playing-chapter' : ''}" data-section-id="${escapeHtml(sec.id)}">
          <button type="button" class="topic-header" aria-expanded="${openClass ? 'true' : 'false'}">
            <div class="topic-top-row">
              <div class="topic-badges">
                <span class="topic-tag">${escapeHtml(sec.label)}</span>
                <span class="topic-playing-pill">● Právě hraje</span>
                ${!audioAllowed ? '<span class="topic-muted-pill">Pouze text</span>' : ''}
              </div>
              <svg class="topic-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <h3 class="topic-headline">${escapeHtml(sec.headline)}</h3>
            ${pointsHtml ? `<ul class="topic-points">${pointsHtml}</ul>` : ''}
          </button>

          <div class="topic-body">
            <div class="topic-toolbar">
              ${jumpButton}
            </div>
            <div class="topic-paragraphs">${paragraphsHtml}</div>
            ${sourcesHtml}
          </div>
        </article>
      `;
    })
    .join('');

  container.querySelectorAll('.topic-header').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.topic-card');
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
    <strong>Vygenerováno:</strong> ${escapeHtml(generatedTime || edition.display_date)}
    ${count ? ` · Analyzováno ${count} článků` : ''}<br/>
    ${sources ? `<strong>Aktivní RSS zdroje:</strong> ${escapeHtml(sources)}` : ''}
  `;
}

function updateHeroPlayButton(isPlaying) {
  const iconEl = document.getElementById('hero-play-icon');
  const labelEl = document.getElementById('hero-play-label');
  iconEl.innerHTML = isPlaying ? PAUSE_ICON_SVG : PLAY_ICON_SVG;
  labelEl.textContent = isPlaying ? 'Pozastavit briefing' : 'Přehrát celý briefing';
}

function highlightActiveChapterCard(chapterId, isPlaying) {
  document.querySelectorAll('.topic-card').forEach((card) => {
    const match = Boolean(chapterId && isPlaying && card.dataset.sectionId === chapterId);
    card.classList.toggle('is-playing-chapter', match);
  });
}

/* ==================== ZÁLOŽKA ARCHIV ==================== */

async function renderArchiveTab() {
  const listEl = document.getElementById('archive-list');
  listEl.innerHTML = '<div class="empty-state">Načítám archiv…</div>';

  const entries = await loadArchiveIndex();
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
          <span class="date-pill">${escapeHtml(entry.display_date || entry.date)}</span>
          <span class="duration-pill">${entry.duration_sec ? formatTime(entry.duration_sec) : '~5 min'}${entry.voice_label ? ` · ${escapeHtml(entry.voice_label.split(' ')[0])}` : ''}</span>
        </div>
        <h3>${escapeHtml(entry.edition_headline || 'Ranní ekonomický přehled')}</h3>
        ${entry.edition_teaser ? `<p>${escapeHtml(entry.edition_teaser)}</p>` : ''}
        <div class="archive-item-actions">
          <button type="button" class="btn-secondary" data-open-archive="${escapeHtml(entry.date)}">Číst vydání</button>
          ${entry.has_audio !== false ? `<button type="button" class="btn-primary" data-play-archive="${escapeHtml(entry.date)}">▶ Přehrát audio</button>` : ''}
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

/* ==================== ZÁLOŽKA NASTAVENÍ ==================== */

function renderSettingsUi() {
  const s = state.settings;

  // Výběr hlasu
  document.querySelectorAll('.voice-option').forEach((opt) => {
    const isSelected = opt.dataset.voice === s.voice;
    opt.classList.toggle('selected', isSelected);
    const radio = opt.querySelector('input[type="radio"]');
    if (radio) radio.checked = isSelected;
  });

  // Rychlost přehrávání
  document.querySelectorAll('#speed-control button').forEach((btn) => {
    const rate = parseFloat(btn.dataset.rate);
    btn.classList.toggle('active', Math.abs(rate - s.playback_rate) < 0.01);
  });

  // Délka briefingu
  document.querySelectorAll('#length-control button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.length === s.briefing_length);
  });

  // ntfy téma
  const ntfyInput = document.getElementById('input-ntfy-topic');
  ntfyInput.value = s.ntfy_topic || '';
  updateNtfyLink(s.ntfy_topic || '');

  // Přepínače kategorií (Kurzy + 5 témat)
  const list = document.getElementById('sections-toggles-list');
  const rows = [
    {
      key: '__markets__',
      label: 'Kurzy měn a Pražská burza',
      description: 'EUR, USD, GBP, CHF + ČEZ, KB, Erste, Moneta, Colt CZ, CSG (výchozí nečíst v audiu)',
      visual: s.include_markets_in_visual,
      audio: s.include_markets_in_audio,
    },
    ...Object.entries(s.sections).map(([key, sec]) => ({
      key,
      label: sec.label,
      description: sec.description,
      visual: sec.visual,
      audio: sec.audio,
    })),
  ];

  list.innerHTML = rows
    .map(
      (row) => `
      <div class="toggle-row" data-key="${escapeHtml(row.key)}">
        <div class="toggle-info">
          <strong>${escapeHtml(row.label)}</strong>
          <span>${escapeHtml(row.description)}</span>
        </div>
        <div class="switch-wrap">
          <label class="switch" aria-label="${escapeHtml(row.label)} – zahrnout do textu">
            <input type="checkbox" data-field="visual" ${row.visual ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
        </div>
        <div class="switch-wrap">
          <label class="switch" aria-label="${escapeHtml(row.label)} – zahrnout do audia">
            <input type="checkbox" data-field="audio" ${row.audio ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
        </div>
      </div>
    `
    )
    .join('');

  list.querySelectorAll('.toggle-row input[type="checkbox"]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.closest('.toggle-row').dataset.key;
      const field = input.dataset.field;
      if (key === '__markets__') {
        if (field === 'visual') state.settings.include_markets_in_visual = input.checked;
        if (field === 'audio') state.settings.include_markets_in_audio = input.checked;
      } else if (state.settings.sections[key]) {
        state.settings.sections[key][field] = input.checked;
      }
      saveUserSettings(state.settings);
      if (state.currentEdition) {
        renderMarkets(state.currentEdition.markets);
        renderSections(state.currentEdition);
      }
      showToast('Nastavení uloženo');
    });
  });
}

function updateNtfyLink(topic) {
  const link = document.getElementById('link-ntfy-open');
  const clean = topic.trim().replace(/^\/+/, '');
  link.href = clean ? `https://ntfy.sh/${encodeURIComponent(clean)}` : 'https://ntfy.sh';
}

function bindSettingsEvents() {
  document.querySelectorAll('.voice-option input[type="radio"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      state.settings.voice = radio.value;
      saveUserSettings(state.settings);
      renderSettingsUi();
      showToast('Hlas uložen pro další vydání');
    });
  });

  document.querySelectorAll('.btn-sample').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      player.playVoiceSample(btn.dataset.sample);
    });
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

  const ntfyInput = document.getElementById('input-ntfy-topic');
  ntfyInput.addEventListener('input', () => {
    state.settings.ntfy_topic = ntfyInput.value.trim();
    saveUserSettings(state.settings);
    updateNtfyLink(state.settings.ntfy_topic);
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    downloadSettingsJson(state.settings);
    showToast('Soubor settings.json stažen');
  });

  document.getElementById('btn-copy-json').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(serializeSettingsForGitHub(state.settings));
      showToast('JSON zkopírován do schránky');
    } catch {
      showToast('Kopírování selhalo – použijte stažení souboru.');
    }
  });

  document.getElementById('btn-reset-settings').addEventListener('click', () => {
    state.settings = resetUserSettings();
    player.setPlaybackRate(state.settings.playback_rate);
    renderSettingsUi();
    if (state.currentEdition) {
      renderMarkets(state.currentEdition.markets);
      renderSections(state.currentEdition);
    }
    showToast('Výchozí nastavení obnoveno');
  });
}

/* ==================== NAVIGACE & INICIALIZACE ==================== */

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
  }
}

async function fetchAndShowLatest({ showFeedback = false } = {}) {
  const refreshBtn = document.getElementById('btn-refresh');
  refreshBtn.classList.add('spinning');
  try {
    const edition = await loadLatestEdition();
    state.latestEdition = edition;
    renderEdition(edition, { isArchive: false });
    if (showFeedback) showToast(`Načteno vydání ${edition.display_date}`);
  } catch (err) {
    console.error(err);
    document.getElementById('edition-headline').textContent = 'Nepodařilo se načíst vydání';
    document.getElementById('edition-teaser').textContent =
      'Zkontrolujte připojení nebo spusťte generátor v GitHub Actions.';
  } finally {
    refreshBtn.classList.remove('spinning');
  }
}

function registerPwaSupport() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service Worker registrace selhala:', err);
      });
    });
  }

  const installBtn = document.getElementById('btn-install-pwa');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    installBtn.hidden = false;
  });

  installBtn.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    installBtn.hidden = true;
  });
}

function init() {
  player = new BriefingPlayer({
    getSettings: () => state.settings,
    onRateChange: (rate) => {
      state.settings.playback_rate = rate;
      saveUserSettings(state.settings);
      renderSettingsUi();
    },
    onChapterChange: (chapter) => {
      state.activeChapterId = chapter ? chapter.id : null;
      highlightActiveChapterCard(state.activeChapterId, player.isPlaying());
    },
    onPlaybackStateChange: (playing) => {
      updateHeroPlayButton(playing);
      highlightActiveChapterCard(state.activeChapterId, playing);
    },
    onToast: showToast,
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('btn-play-briefing').addEventListener('click', () => {
    player.togglePlay();
  });

  document.getElementById('btn-toggle-expand-all').addEventListener('click', (e) => {
    state.expandedAll = !state.expandedAll;
    e.currentTarget.textContent = state.expandedAll ? 'Sbalit vše' : 'Rozbalit vše';
    e.currentTarget.setAttribute('aria-expanded', String(state.expandedAll));
    document.querySelectorAll('.topic-card').forEach((card) => {
      card.classList.toggle('open', state.expandedAll);
      card.querySelector('.topic-header')?.setAttribute('aria-expanded', String(state.expandedAll));
    });
  });

  document.getElementById('btn-back-latest').addEventListener('click', () => {
    if (state.latestEdition) {
      renderEdition(state.latestEdition, { isArchive: false });
    }
  });

  document.getElementById('btn-refresh').addEventListener('click', () => {
    fetchAndShowLatest({ showFeedback: true });
  });

  renderSettingsUi();
  bindSettingsEvents();
  registerPwaSupport();
  fetchAndShowLatest();
}

init();
