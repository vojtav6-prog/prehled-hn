/**
 * Audio přehrávač na pozadí (HTML5 <audio> + Media Session API) s instantním přepínáním variant hlasu Antonín.
 * - Zachovává přesnou pozici (currentTime) a stav přehrávání při přepnutí hlasu
 * - Automaticky přeskakuje témata s prioritou 0 %
 */

import { resolveAssetUrl } from './data.js';
import { VOICE_PRESETS, getVoicePreset } from './settings.js';

export const PLAYBACK_RATES = [0.8, 1.0, 1.25, 1.5, 1.75, 2.0];

const PLAY_SVG = '<polygon points="6 3 20 12 6 21 6 3"/>';
const PAUSE_SVG = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export class BriefingPlayer {
  constructor({
    getSettings,
    onRateChange,
    onVoiceChange,
    onChapterChange,
    onPlaybackStateChange,
    onAvailabilityChange,
    onSampleStateChange,
    onToast,
  }) {
    this.audio = document.getElementById('briefing-audio');
    this.seekEl = document.getElementById('player-seek');
    this.curTimeEl = document.getElementById('player-current-time');
    this.durTimeEl = document.getElementById('player-duration-time');
    this.titleEl = document.getElementById('player-title');
    this.chapterEl = document.getElementById('player-chapter');
    this.voiceSelectEl = document.getElementById('player-voice-select');
    this.playBtn = document.getElementById('btn-play-pause');
    this.miniPlaySvg = document.getElementById('mini-play-svg');
    this.backBtn = document.getElementById('btn-back-15');
    this.fwdBtn = document.getElementById('btn-fwd-15');
    this.speedBtn = document.getElementById('btn-speed');

    this.getSettings = getSettings;
    this.onRateChange = onRateChange;
    this.onVoiceChange = onVoiceChange;
    this.onChapterChange = onChapterChange;
    this.onPlaybackStateChange = onPlaybackStateChange;
    this.onAvailabilityChange = onAvailabilityChange;
    this.onSampleStateChange = onSampleStateChange;
    this.onToast = onToast;

    this.edition = null;
    this.activeVoiceId = 'antonin';
    this.activeVariant = null;
    this.chapters = [];
    this.activeChapterId = null;
    this.isSeeking = false;
    this.audioAvailable = false;
    this.fallbackSrcTried = false;
    this.pendingSwitch = null;

    this.sampleAudio = null;
    this.activeSampleId = null;
    this.lastSavedSec = -1;

    this._populateVoiceSelect();
    this._bindDomEvents();
    this._bindAudioEvents();
    this._setupMediaSessionHandlers();
  }

  _populateVoiceSelect() {
    if (!this.voiceSelectEl) return;
    this.voiceSelectEl.innerHTML = VOICE_PRESETS.map(
      (v) => `<option value="${v.id}">${v.shortLabel}</option>`
    ).join('');
  }

  _bindDomEvents() {
    this.playBtn?.addEventListener('click', () => this.togglePlay());
    this.backBtn?.addEventListener('click', () => this.skip(-15));
    this.fwdBtn?.addEventListener('click', () => this.skip(15));
    this.speedBtn?.addEventListener('click', () => this.cyclePlaybackRate());

    this.voiceSelectEl?.addEventListener('change', () => {
      const nextVoice = this.voiceSelectEl.value;
      this.switchVoice(nextVoice, { notifyParent: true });
    });

    this.seekEl?.addEventListener('input', () => {
      this.isSeeking = true;
      const target = parseFloat(this.seekEl.value) || 0;
      if (this.curTimeEl) this.curTimeEl.textContent = formatTime(target);
    });

    const commitSeek = () => {
      if (!this.isSeeking) return;
      this.isSeeking = false;
      const target = parseFloat(this.seekEl?.value || '0') || 0;
      this.seekTo(target);
    };

    this.seekEl?.addEventListener('change', commitSeek);
    this.seekEl?.addEventListener('pointerup', commitSeek);
  }

  _bindAudioEvents() {
    if (!this.audio) return;

    this.audio.addEventListener('loadedmetadata', () => {
      const dur = this._getDuration();
      this.audioAvailable = dur > 0;
      this.onAvailabilityChange?.(this.audioAvailable);
      if (this.seekEl) this.seekEl.max = String(dur || 100);
      if (this.durTimeEl) this.durTimeEl.textContent = formatTime(dur);

      if (this.pendingSwitch) {
        const { ratio, exactSec, shouldPlay, voiceLabel } = this.pendingSwitch;
        this.pendingSwitch = null;
        let targetSec = 0;
        if (dur > 0) {
          targetSec = ratio > 0 ? ratio * dur : exactSec;
          targetSec = Math.max(0, Math.min(dur - 0.5, targetSec));
        }
        this.audio.currentTime = targetSec;
        if (this.seekEl) this.seekEl.value = String(targetSec);
        if (this.curTimeEl) this.curTimeEl.textContent = formatTime(targetSec);
        this._applyPlaybackRate(this.getSettings().playback_rate || 1.0);
        this._updateMediaSessionMetadata();
        this._syncPositionState();
        if (shouldPlay) {
          this.audio.play().catch(() => {});
        } else if (this.chapterEl) {
          this.chapterEl.textContent = `${voiceLabel} · Připraveno k poslechu`;
        }
        if (voiceLabel) {
          this.onToast?.(`Hlas přepnut: ${voiceLabel}`);
        }
        return;
      }

      this._restorePosition();
      this._syncPositionState();
    });

    this.audio.addEventListener('timeupdate', () => {
      const now = this.audio.currentTime || 0;
      const dur = this._getDuration();

      if (!this.isSeeking) {
        if (this.seekEl) {
          this.seekEl.max = String(dur || 100);
          this.seekEl.value = String(now);
        }
        if (this.curTimeEl) this.curTimeEl.textContent = formatTime(now);
        if (this.durTimeEl) this.durTimeEl.textContent = formatTime(dur);
      }

      this._handleChapterTrackingAndSkip(now);
      this._persistPosition(now);
    });

    this.audio.addEventListener('play', () => {
      this.stopVoiceSample();
      this._applyPlaybackRate(this.getSettings().playback_rate);
      this._updatePlayUi(true);
      this._updateMediaSessionMetadata();
      this._syncPositionState();
    });

    this.audio.addEventListener('pause', () => {
      this._updatePlayUi(false);
      this._syncPositionState();
    });

    this.audio.addEventListener('ended', () => {
      this._updatePlayUi(false);
      this._clearSavedPosition();
      this._setActiveChapter(null);
      if (this.chapterEl) this.chapterEl.textContent = 'Přehrávání dokončeno';
      this._syncPositionState();
    });

    this.audio.addEventListener('error', () => {
      const fallbackRel = this.activeVariant?.latest_file || this.edition?.audio?.latest_file;
      if (!this.fallbackSrcTried && fallbackRel) {
        this.fallbackSrcTried = true;
        const fallbackUrl = resolveAssetUrl(fallbackRel);
        if (fallbackUrl && !this.audio.src.endsWith(fallbackRel)) {
          this.audio.src = fallbackUrl;
          this.audio.load();
          return;
        }
      }
      this.pendingSwitch = null;
      this.audioAvailable = false;
      this._updatePlayUi(false);
      if (this.chapterEl) this.chapterEl.textContent = 'Audio soubor ještě nebyl vygenerován';
      this.onAvailabilityChange?.(false);
    });
  }

  _setupMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;

    const safeHandler = (action, fn) => {
      try {
        navigator.mediaSession.setActionHandler(action, fn);
      } catch {
        // Některé prohlížeče nepodporují všechny akce
      }
    };

    safeHandler('play', () => this.play());
    safeHandler('pause', () => this.pause());
    safeHandler('seekbackward', (details) => this.skip(-(details?.seekOffset || 15)));
    safeHandler('seekforward', (details) => this.skip(details?.seekOffset || 15));
    safeHandler('seekto', (details) => {
      if (typeof details?.seekTime === 'number') {
        this.seekTo(details.seekTime);
      }
    });
    safeHandler('previoustrack', () => this.jumpRelativeChapter(-1));
    safeHandler('nexttrack', () => this.jumpRelativeChapter(1));
  }

  _resolveVariant(edition, preferredVoiceId) {
    const audioInfo = edition?.audio || {};
    const variants = audioInfo.variants || {};
    const normalized = getVoicePreset(preferredVoiceId).id;

    if (variants[normalized]) {
      return { voiceId: normalized, variant: variants[normalized] };
    }
    const defaultId = getVoicePreset(audioInfo.default_voice || audioInfo.voice).id;
    if (variants[defaultId]) {
      return { voiceId: defaultId, variant: variants[defaultId] };
    }
    const firstAllowed = VOICE_PRESETS.find((v) => variants[v.id]);
    if (firstAllowed) {
      return { voiceId: firstAllowed.id, variant: variants[firstAllowed.id] };
    }
    if (audioInfo.file) {
      return {
        voiceId: defaultId,
        variant: {
          id: defaultId,
          ready: audioInfo.ready !== false,
          file: audioInfo.file,
          latest_file: audioInfo.latest_file || 'data/audio/latest.mp3',
          voice_label: audioInfo.voice_label || getVoicePreset(defaultId).label,
          duration_sec: audioInfo.duration_sec || 0,
          chapters: audioInfo.chapters || [],
        },
      };
    }
    return { voiceId: normalized, variant: null };
  }

  loadEdition(edition, { autoplay = false } = {}) {
    if (!edition || !this.audio) return;
    const isSameEdition = this.edition && this.edition.date === edition.date;
    this.edition = edition;

    const preferredVoice = this.getSettings().voice;
    const { voiceId, variant } = this._resolveVariant(edition, preferredVoice);
    const isSameVoice = this.activeVoiceId === voiceId;

    this.activeVoiceId = voiceId;
    this.activeVariant = variant;
    this.chapters = Array.isArray(variant?.chapters) ? variant.chapters : [];
    this.fallbackSrcTried = false;
    this.pendingSwitch = null;

    if (this.voiceSelectEl) {
      this.voiceSelectEl.value = voiceId;
      const variants = edition.audio?.variants || {};
      const availableCount = VOICE_PRESETS.filter((v) => Boolean(variants[v.id])).length;
      this.voiceSelectEl.hidden = availableCount < 2;
    }

    const displayDate = edition.display_date || edition.date || '';
    if (this.titleEl) this.titleEl.textContent = `Přehled HN · ${displayDate}`;

    const rate = this.getSettings().playback_rate || 1.0;
    this._applyPlaybackRate(rate);

    const readyFlag = edition.audio?.ready !== false && variant?.ready !== false;
    const primaryRel = variant?.file || variant?.latest_file || '';
    const src = readyFlag ? resolveAssetUrl(primaryRel) : '';

    if (!src) {
      this.audioAvailable = false;
      this.audio.pause();
      this.audio.removeAttribute('src');
      if (this.seekEl) this.seekEl.value = '0';
      if (this.curTimeEl) this.curTimeEl.textContent = '0:00';
      if (this.durTimeEl) this.durTimeEl.textContent = '0:00';
      if (this.chapterEl) this.chapterEl.textContent = 'Audio čeká na vygenerování v GitHub Actions';
      this.onAvailabilityChange?.(false);
      return;
    }

    this.audioAvailable = true;
    this.onAvailabilityChange?.(true);

    const preset = getVoicePreset(voiceId);
    if (this.chapterEl) this.chapterEl.textContent = `${preset.shortLabel} · Připraveno k poslechu`;

    if (!isSameEdition || !isSameVoice || !this.audio.src.endsWith(primaryRel.replace(/^\.?\//, ''))) {
      this.audio.src = src;
      this.audio.load();
      const knownDur = Number(variant?.duration_sec) || 0;
      if (knownDur > 0) {
        if (this.seekEl) this.seekEl.max = String(knownDur);
        if (this.durTimeEl) this.durTimeEl.textContent = formatTime(knownDur);
      }
    }

    this._updateMediaSessionMetadata();

    if (autoplay) {
      this.play();
    }
  }

  /**
   * Instantní přepnutí varianty hlasu Antonín za běhu bez ztráty aktuální sekundy.
   */
  switchVoice(newVoiceId, { notifyParent = false } = {}) {
    const normalized = getVoicePreset(newVoiceId).id;
    const preset = getVoicePreset(normalized);

    if (this.voiceSelectEl) {
      this.voiceSelectEl.value = normalized;
    }

    if (notifyParent) {
      this.onVoiceChange?.(normalized);
    }

    if (!this.edition || !this.audio) {
      this.activeVoiceId = normalized;
      return;
    }

    const variants = this.edition.audio?.variants || {};
    const targetVariant = variants[normalized];
    if (!targetVariant || !targetVariant.file) {
      this.onToast?.('Toto vydání nemá samostatnou stopu pro zvolenou variantu.');
      return;
    }

    if (
      normalized === this.activeVoiceId &&
      this.audio.src.endsWith(targetVariant.file.replace(/^\.?\//, ''))
    ) {
      return;
    }

    const wasPlaying = this.isPlaying();
    const prevTime = this.audio.currentTime || 0;
    const prevDur = this._getDuration();
    const ratio = prevDur > 0 && prevTime > 0 ? Math.min(0.995, prevTime / prevDur) : 0;

    this.activeVoiceId = normalized;
    this.activeVariant = targetVariant;
    this.chapters = Array.isArray(targetVariant.chapters) ? targetVariant.chapters : [];
    this.fallbackSrcTried = false;
    this.pendingSwitch = {
      ratio,
      exactSec: prevTime,
      shouldPlay: wasPlaying,
      voiceLabel: preset.shortLabel,
    };

    const nextSrc = resolveAssetUrl(targetVariant.file);
    if (this.chapterEl) this.chapterEl.textContent = `Přepínám na ${preset.shortLabel}…`;
    this.audio.pause();
    this.audio.src = nextSrc;
    this.audio.load();
  }

  getActiveDurationSec() {
    const fromAudio =
      this.audio && Number.isFinite(this.audio.duration) && this.audio.duration > 0
        ? this.audio.duration
        : 0;
    return fromAudio || Number(this.activeVariant?.duration_sec) || Number(this.edition?.audio?.duration_sec) || 0;
  }

  async play() {
    if (!this.audioAvailable || !this.audio?.src) {
      this.onToast?.('Audio pro toto vydání zatím není dostupné.');
      return;
    }
    this.stopVoiceSample();
    this._applyPlaybackRate(this.getSettings().playback_rate || 1.0);
    try {
      await this.audio.play();
    } catch (err) {
      console.warn('Přehrávání blokováno nebo selhalo:', err);
      this.onToast?.('Klepněte prosím ještě jednou pro spuštění zvuku.');
    }
  }

  pause() {
    this.audio?.pause();
  }

  togglePlay() {
    if (!this.audioAvailable) {
      this.onToast?.('Audio soubor ještě nebyl vygenerován (spusťte workflow v GitHub Actions).');
      return;
    }
    if (this.audio?.paused) {
      this.play();
    } else {
      this.pause();
    }
  }

  isPlaying() {
    return Boolean(this.audio && !this.audio.paused && !this.audio.ended);
  }

  isAudioAvailable() {
    return this.audioAvailable;
  }

  skip(deltaSeconds) {
    if (!this.audioAvailable || !this.audio) return;
    const dur = this._getDuration();
    const next = Math.max(0, Math.min(dur || Infinity, (this.audio.currentTime || 0) + deltaSeconds));
    this.seekTo(next);
  }

  seekTo(targetSeconds) {
    if (!this.audioAvailable || !this.audio?.src) return;
    const dur = this._getDuration();
    const clamped = Math.max(0, dur ? Math.min(dur, targetSeconds) : targetSeconds);
    this.audio.currentTime = clamped;
    if (this.seekEl) this.seekEl.value = String(clamped);
    if (this.curTimeEl) this.curTimeEl.textContent = formatTime(clamped);
    this._syncPositionState();
  }

  jumpToChapter(chapterId) {
    if (!this.audioAvailable) {
      this.onToast?.('Audio pro toto vydání zatím není dostupné.');
      return;
    }
    if (!this._isChapterEnabled(chapterId)) {
      this.onToast?.('Toto téma má v Nastavení prioritu 0 %.');
      return;
    }
    const chap = this.chapters.find((c) => c.id === chapterId);
    if (!chap) {
      this.onToast?.('Tato sekce není v aktuální audio nahrávce.');
      return;
    }
    this.seekTo(chap.start_sec);
    this.play();
  }

  jumpRelativeChapter(direction) {
    if (!this.chapters.length) {
      this.skip(direction * 15);
      return;
    }
    const now = this.audio?.currentTime || 0;
    const enabled = this.chapters.filter((c) => this._isChapterEnabled(c.id));
    if (!enabled.length) return;

    let idx = enabled.findIndex((c) => now >= c.start_sec - 0.5 && now < c.end_sec);
    if (idx === -1) idx = 0;

    if (direction < 0 && now - enabled[idx].start_sec > 4) {
      this.seekTo(enabled[idx].start_sec);
      return;
    }

    const nextIdx = Math.max(0, Math.min(enabled.length - 1, idx + direction));
    this.seekTo(enabled[nextIdx].start_sec);
  }

  setPlaybackRate(rate) {
    const valid = PLAYBACK_RATES.includes(rate) ? rate : 1.0;
    this._applyPlaybackRate(valid);
    this.onRateChange?.(valid);
    this._syncPositionState();
  }

  cyclePlaybackRate() {
    const current = this.audio?.playbackRate || 1.0;
    const idx = PLAYBACK_RATES.findIndex((r) => Math.abs(r - current) < 0.01);
    const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
    this.setPlaybackRate(next);
    this.onToast?.(`Rychlost přehrávání: ${this._formatRate(next)}`);
  }

  playVoiceSample(presetId) {
    if (this.activeSampleId === presetId && this.sampleAudio) {
      this.stopVoiceSample();
      return;
    }

    this.stopVoiceSample();
    if (this.isPlaying()) {
      this.pause();
    }

    const preset = getVoicePreset(presetId);
    const audio = new Audio(`${preset.sampleFile}?v=4`);
    this.sampleAudio = audio;
    this.activeSampleId = preset.id;
    this.onSampleStateChange?.(preset.id);

    audio.addEventListener('ended', () => {
      if (this.activeSampleId === preset.id) {
        this.stopVoiceSample();
      }
    });

    audio.addEventListener('error', () => {
      if (this.activeSampleId === preset.id) {
        this.stopVoiceSample();
      }
      this.onToast?.(`Ukázka hlasu „${preset.shortLabel}“ není dostupná.`);
    });

    audio.play().catch(() => {
      this.stopVoiceSample();
      this.onToast?.('Nepodařilo se přehrát ukázku hlasu.');
    });
  }

  stopVoiceSample() {
    if (this.sampleAudio) {
      this.sampleAudio.pause();
      this.sampleAudio.src = '';
      this.sampleAudio = null;
    }
    if (this.activeSampleId !== null) {
      this.activeSampleId = null;
      this.onSampleStateChange?.(null);
    }
  }

  _applyPlaybackRate(rate) {
    const safeRate = Number(rate) || 1.0;
    if (this.audio) this.audio.playbackRate = safeRate;
    if (this.speedBtn) this.speedBtn.textContent = this._formatRate(safeRate);
  }

  _formatRate(rate) {
    return Number.isInteger(rate) ? `${rate}.0×` : `${rate}×`;
  }

  _getDuration() {
    if (this.audio && Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
      return this.audio.duration;
    }
    return Number(this.activeVariant?.duration_sec) || Number(this.edition?.audio?.duration_sec) || 0;
  }

  _isChapterEnabled(chapterId) {
    if (chapterId === 'intro' || chapterId === 'outro') return true;
    const weights = this.getSettings().topic_weights || {};
    if (chapterId in weights) {
      return Number(weights[chapterId]) > 0;
    }
    return true;
  }

  _handleChapterTrackingAndSkip(currentSec) {
    if (!this.chapters.length) return;

    const current = this.chapters.find(
      (c) => currentSec >= c.start_sec - 0.15 && currentSec < c.end_sec - 0.1
    );
    if (!current) return;

    // Téma s prioritou 0 % se při přehrávání automaticky přeskočí
    if (!this._isChapterEnabled(current.id) && this.isPlaying()) {
      const nextEnabled = this.chapters.find(
        (c) => c.start_sec >= current.end_sec - 0.1 && this._isChapterEnabled(c.id)
      );
      if (nextEnabled) {
        this.seekTo(nextEnabled.start_sec);
        return;
      }
      this.pause();
      return;
    }

    if (current.id !== this.activeChapterId) {
      this._setActiveChapter(current);
    }
  }

  _setActiveChapter(chapter) {
    this.activeChapterId = chapter ? chapter.id : null;
    if (chapter && this.chapterEl) {
      this.chapterEl.textContent = `Právě hraje: ${chapter.label}`;
    }
    this.onChapterChange?.(chapter);
    this._updateMediaSessionMetadata(chapter);
  }

  _updatePlayUi(playing) {
    if (this.miniPlaySvg) this.miniPlaySvg.innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
      } catch {
        // ignore
      }
    }
    this.onPlaybackStateChange?.(playing);
  }

  _updateMediaSessionMetadata(activeChapter = null) {
    if (!('mediaSession' in navigator) || !this.edition) return;

    const displayDate = this.edition.display_date || this.edition.date || '';
    const preset = getVoicePreset(this.activeVoiceId);
    const artistLine = activeChapter
      ? `${activeChapter.label} · ${preset.shortLabel}`
      : `${preset.label} · Přehled HN`;

    const icon192 = new URL('./assets/icon-192.png', window.location.href).href;
    const icon512 = new URL('./assets/icon-512.png', window.location.href).href;

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `Přehled HN – ${displayDate}`,
        artist: artistLine,
        album: 'Přehled HN',
        artwork: [
          { src: icon192, sizes: '192x192', type: 'image/png' },
          { src: icon512, sizes: '512x512', type: 'image/png' },
        ],
      });
    } catch {
      // ignore
    }
  }

  _syncPositionState() {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') {
      return;
    }
    const duration = this._getDuration();
    if (!Number.isFinite(duration) || duration <= 0) return;

    const position = Math.min(duration, Math.max(0, this.audio?.currentTime || 0));
    const rate = Math.max(0.5, Number(this.audio?.playbackRate) || 1.0);
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: rate,
        position,
      });
    } catch {
      // ignore
    }
  }

  _positionKey() {
    return this.edition?.date ? `prehled_hn_pos_${this.edition.date}` : null;
  }

  _persistPosition(sec) {
    const key = this._positionKey();
    if (!key) return;
    const rounded = Math.floor(sec);
    if (Math.abs(rounded - this.lastSavedSec) < 3) return;
    this.lastSavedSec = rounded;
    try {
      localStorage.setItem(key, String(rounded));
    } catch {
      // ignore
    }
  }

  _restorePosition() {
    const key = this._positionKey();
    if (!key || !this.audio) return;
    try {
      const saved = Number(localStorage.getItem(key) || '0');
      const dur = this._getDuration();
      if (saved > 5 && dur > 0 && saved < dur - 8) {
        this.audio.currentTime = saved;
        if (this.seekEl) this.seekEl.value = String(saved);
        if (this.curTimeEl) this.curTimeEl.textContent = formatTime(saved);
      }
    } catch {
      // ignore
    }
  }

  _clearSavedPosition() {
    const key = this._positionKey();
    if (!key) return;
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
}
