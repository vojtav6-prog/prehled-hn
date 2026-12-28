/**
 * Hlavní řadič PWA aplikace Přehled HN.
 */

import { loadArchiveEdition, loadArchiveIndex, loadLatestEdition } from './data.js';
import { BriefingPlayer, formatTime } from './player.js';
import {
  VOICE_PRESETS,
  applyTheme,
  downloadSettingsJson,
  loadUserSettings,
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
};

let player;
let toastTimer = null;

function showToast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('visible'), 2500);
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

  if (isArchive) {
    banner.hidden = false;
    bannerText.textContent = `Archivní vydání · ${formattedDate}`;
  } else {
    banner.hidden = true;
  }

  document.getElementById('hero-date').textContent = formattedDate;

  renderMarkets(edition.markets);
  renderSections(edition);
  renderFooter(edition);

  player.loadEdition(edition);
  updateHeroPlayButton(player.isPlaying(), player.isAudioAvailable());
}

function renderMarkets(markets) {
  const card = document.getElementById('markets-card');
  if (!state.settings.include_markets_in_visual || !markets) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  const asOfEl = document.getElementById('markets-asof');
  asOfEl.textContent = `ČNB ${markets.cnb_date || ''} · BCPP`;

  const currenciesGrid = document.getElementById('currencies-grid');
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

  const stocksGrid = document.getElementById('stocks-grid');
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

function renderSections(edition) {
  const container = document.getElementById('sections-list');
  const activeVariant = edition.audio?.variants?.[state.settings.voice];
  const chapters = activeVariant?.chapters || edition.audio?.chapters || [];
  const chapterIds = new Set(chapters.map((c) => c.id));
  const sections = Array.isArray(edition.sections) ? edition.sections : [];

  // Zajistíme, že Nemovitosti a stavba jsou vždy první i u starších archivních JSONů
  const orderedSections = [...sections].sort((a, b) => {
    if (a.id === 'nemovitosti_stavba') return -1;
    if (b.id === 'nemovitosti_stavba') return 1;
    return 0;
  });

  const visibleSections = orderedSections.filter((sec) => {
    const cfg = state.settings.sections?.[sec.id];
    return cfg ? Boolean(cfg.visual) : true;
  });

  if (!visibleSections.length) {
    container.innerHTML =
      '<div class="empty-state">V Nastavení máte vypnuté všechny textové kategorie.</div>';
    return;
  }

  container.innerHTML = visibleSections
    .map((sec) => {
      const cfg = state.settings.sections?.[sec.id];
      const audioAllowed = cfg ? Boolean(cfg.audio) : true;
      const hasChapter = chapterIds.has(sec.id) && edition.audio?.ready !== false;
      const isPlayingHere = state.activeChapterId === sec.id && player.isPlaying();
      const isLead = sec.id === 'nemovitosti_stavba';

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
          : `<span class="topic-muted-pill">${audioAllowed ? 'Audio není u tohoto vydání dostupné' : 'Vypnuto v audiu (Nastavení)'}</span>`;

      return `
        <article class="topic-item ${isPlayingHere ? 'is-playing-chapter' : ''}" data-section-id="${escapeHtml(sec.id)}">
          <button type="button" class="topic-header" aria-expanded="false">
            <div class="topic-top-row">
              <div class="topic-badges">
                <span class="topic-tag">${escapeHtml(sec.label)}</span>
                ${isLead ? '<span class="topic-lead-badge">Hlavní téma</span>' : ''}
                <span class="topic-playing-pill">● Právě hraje</span>
                ${!audioAllowed ? '<span class="topic-muted-pill">Pouze text</span>' : ''}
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

  btn.classList.toggle('is-disabled', !isAvailable);
  noticeEl.hidden = isAvailable;

  const durSec = player.getActiveDurationSec();
  durationEl.textContent = isAvailable && durSec > 0 ? formatTime(durSec) : 'bez audia';

  if (!isAvailable) {
    iconEl.innerHTML = PLAY_ICON_SVG;
    labelEl.textContent = 'Audio zatím není k dispozici';
    return;
  }

  iconEl.innerHTML = isPlaying ? PAUSE_ICON_SVG : PLAY_ICON_SVG;
  labelEl.textContent = isPlaying ? 'Pozastavit briefing' : 'Spustit briefing';
}

function highlightActiveChapterCard(chapterId, isPlaying) {
  document.querySelectorAll('.topic-item').forEach((card) => {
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

/* ==================== ZÁLOŽKA NASTAVENÍ ==================== */

function renderVoiceList() {
  const container = document.getElementById('voice-list');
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
      // Okamžitě přepne i aktivní přehrávač ze stejné sekundy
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

  document.querySelectorAll('#speed-control button').forEach((btn) => {
    const rate = parseFloat(btn.dataset.rate);
    btn.classList.toggle('active', Math.abs(rate - s.playback_rate) < 0.01);
  });

  document.querySelectorAll('#length-control button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.length === s.briefing_length);
  });

  const ntfyInput = document.getElementById('input-ntfy-topic');
  ntfyInput.value = s.ntfy_topic || '';
  updateNtfyLink(s.ntfy_topic || '');

  const list = document.getElementById('sections-toggles-list');
  const rows = [
    {
      key: '__markets__',
      label: 'Kurzy měn a Pražská burza',
      description: 'EUR, USD, GBP, CHF + ČEZ, KB, Erste, Moneta, Colt CZ, CSG (v audiu výchozí vypnuto)',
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

function setThemeChoice(themeChoice) {
  state.settings.theme = themeChoice;
  saveUserSettings(state.settings);
  applyTheme(themeChoice);
  renderSettingsUi();
}

function bindSettingsEvents() {
  // Rychlý přepínač Světlý / Tmavý v horní liště
  document.getElementById('btn-theme-toggle').addEventListener('click', () => {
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
    document.getElementById('hero-date').textContent = 'Chyba načítání';
    updateHeroPlayButton(false, false);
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

  document.getElementById('btn-play-briefing').addEventListener('click', () => {
    player.togglePlay();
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
