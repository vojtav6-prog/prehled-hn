/**
 * Audio přehrávač na pozadí (HTML5 <audio> + Media Session API pro zamčenou obrazovku Androidu).
 * Podporuje přeskoky ±15 s, rychlost 0.8×–2.0×, časové kapitoly, automatické přeskakování vypnutých
 * sekcí, přehrávání 6 reálných edge-tts ukázek hlasů a jasné stavy při chybějícím MP3.
 */

import { resolveAssetUrl } from './data.js';
import { getVoicePreset } from './settings.js';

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

export function formatDurationCz(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Audio zatím není k dispozici';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins === 0) return `${secs} s`;
  if (secs === 0) return `${mins} min`;
  return `${mins} min ${secs} s`;
}

export class BriefingPlayer {
  constructor({
    getSettings,
    onRateChange,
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
    this.playBtn = document.getElementById('btn-play-pause');
    this.miniPlaySvg = document.getElementById('mini-play-svg');
    this.backBtn = document.getElementById('btn-back-15');
    this.fwdBtn = document.getElementById('btn-fwd-15');
    this.speedBtn = document.getElementById('btn-speed');

    this.getSettings = getSettings;
    this.onRateChange = onRateChange;
    this.onChapterChange = onChapterChange;
    this.onPlaybackStateChange = onPlaybackStateChange;
    this.onAvailabilityChange = onAvailabilityChange;
    this.onSampleStateChange = onSampleStateChange;
    this.onToast = onToast;

    this.edition = null;
    this.chapters = [];
    this.activeChapterId = null;
    this.isSeeking = false;
    this.audioAvailable = false;
    this.fallbackSrcTried = false;

    this.sampleAudio = null;
    this.activeSampleId = null;
    this.lastSavedSec = -1;

    this._bindDomEvents();
    this._bindAudioEvents();
    this._setupMediaSessionHandlers();
  }

  _bindDomEvents() {
    this.playBtn.addEventListener('click', () => this.togglePlay());
    this.backBtn.addEventListener('click', () => this.skip(-15));
    this.fwdBtn.addEventListener('click', () => this.skip(15));
    this.speedBtn.addEventListener('click', () => this.cyclePlaybackRate());

    this.seekEl.addEventListener('input', () => {
      this.isSeeking = true;
      const target = parseFloat(this.seekEl.value) || 0;
      this.curTimeEl.textContent = formatTime(target);
    });

    const commitSeek = () => {
      if (!this.isSeeking) return;
      this.isSeeking = false;
      const target = parseFloat(this.seekEl.value) || 0;
      this.seekTo(target);
    };

    this.seekEl.addEventListener('change', commitSeek);
    this.seekEl.addEventListener('pointerup', commitSeek);
  }

  _bindAudioEvents() {
    this.audio.addEventListener('loadedmetadata', () => {
      const dur = this._getDuration();
      this.audioAvailable = dur > 0;
      this.onAvailabilityChange?.(this.audioAvailable);
      this.seekEl.max = String(dur || 100);
      this.durTimeEl.textContent = formatTime(dur);
      this._restorePosition();
      this._syncPositionState();
    });

    this.audio.addEventListener('timeupdate', () => {
      const now = this.audio.currentTime || 0;
      const dur = this._getDuration();

      if (!this.isSeeking) {
        this.seekEl.max = String(dur || 100);
        this.seekEl.value = String(now);
        this.curTimeEl.textContent = formatTime(now);
        this.durTimeEl.textContent = formatTime(dur);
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
      this.chapterEl.textContent = 'Přehrávání dokončeno';
      this._syncPositionState();
    });

    this.audio.addEventListener('error', () => {
      // Zkusíme ještě záložní data/audio/latest.mp3 pokud se primární archivní soubor nenačetl
      const fallbackRel = this.edition?.audio?.latest_file;
      if (!this.fallbackSrcTried && fallbackRel) {
        this.fallbackSrcTried = true;
        const fallbackUrl = resolveAssetUrl(fallbackRel);
        if (fallbackUrl && !this.audio.src.endsWith(fallbackRel)) {
          this.audio.src = fallbackUrl;
          this.audio.load();
          return;
        }
      }
      this.audioAvailable = false;
      this._updatePlayUi(false);
      this.chapterEl.textContent = 'Audio soubor ještě nebyl vygenerován';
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

  loadEdition(edition, { autoplay = false } = {}) {
    if (!edition) return;
    const isSame = this.edition && this.edition.date === edition.date;
    this.edition = edition;
    this.chapters = Array.isArray(edition.audio?.chapters) ? edition.audio.chapters : [];
    this.fallbackSrcTried = false;

    const displayDate = edition.display_date || edition.date || '';
    this.titleEl.textContent = `Přehled HN – ${displayDate}`;

    const rate = this.getSettings().playback_rate || 1.0;
    this._applyPlaybackRate(rate);

    const readyFlag = edition.audio?.ready !== false;
    const primaryRel = edition.audio?.file || edition.audio?.latest_file || '';
    const src = readyFlag ? resolveAssetUrl(primaryRel) : '';

    if (!src) {
      this.audioAvailable = false;
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.seekEl.value = '0';
      this.curTimeEl.textContent = '0:00';
      this.durTimeEl.textContent = '0:00';
      this.chapterEl.textContent = 'Audio čeká na vygenerování v GitHub Actions';
      this.onAvailabilityChange?.(false);
      return;
    }

    this.audioAvailable = true;
    this.onAvailabilityChange?.(true);

    const preset = getVoicePreset(edition.audio?.voice);
    this.chapterEl.textContent = `${edition.audio?.voice_label || preset.shortLabel} · Připraveno k poslechu`;

    if (!isSame || !this.audio.src.endsWith(primaryRel.replace(/^\.?\//, ''))) {
      this.audio.src = src;
      this.audio.load();
      const knownDur = Number(edition.audio?.duration_sec) || 0;
      if (knownDur > 0) {
        this.seekEl.max = String(knownDur);
        this.durTimeEl.textContent = formatTime(knownDur);
      }
    }

    this._updateMediaSessionMetadata();

    if (autoplay) {
      this.play();
    }
  }

  async play() {
    if (!this.audioAvailable || !this.audio.src) {
      this.onToast?.('Audio pro toto vydání ještě není vygenerované. Spusťte workflow v GitHub Actions.');
      return;
    }
    this.stopVoiceSample();
    this._applyPlaybackRate(this.getSettings().playback_rate || 1.0);
    try {
      await this.audio.play();
    } catch (err) {
      console.warn('Přehrávání blokováno nebo selhalo:', err);
      this.onToast?.('Nepodařilo se spustit audio – zkuste klepnout ještě jednou.');
    }
  }

  pause() {
    this.audio.pause();
  }

  togglePlay() {
    if (!this.audioAvailable) {
      this.onToast?.('Audio soubor ještě nebyl vygenerován (spusťte běh v GitHub Actions).');
      return;
    }
    if (this.audio.paused) {
      this.play();
    } else {
      this.pause();
    }
  }

  isPlaying() {
    return !this.audio.paused && !this.audio.ended;
  }

  isAudioAvailable() {
    return this.audioAvailable;
  }

  skip(deltaSeconds) {
    if (!this.audioAvailable) return;
    const dur = this._getDuration();
    const next = Math.max(0, Math.min(dur || Infinity, (this.audio.currentTime || 0) + deltaSeconds));
    this.seekTo(next);
  }

  seekTo(targetSeconds) {
    if (!this.audioAvailable || !this.audio.src) return;
    const dur = this._getDuration();
    const clamped = Math.max(0, dur ? Math.min(dur, targetSeconds) : targetSeconds);
    this.audio.currentTime = clamped;
    this.seekEl.value = String(clamped);
    this.curTimeEl.textContent = formatTime(clamped);
    this._syncPositionState();
  }

  jumpToChapter(chapterId) {
    if (!this.audioAvailable) {
      this.onToast?.('Audio pro toto vydání zatím není dostupné.');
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
    const now = this.audio.currentTime || 0;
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
    const current = this.audio.playbackRate || 1.0;
    const idx = PLAYBACK_RATES.findIndex((r) => Math.abs(r - current) < 0.01);
    const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
    this.setPlaybackRate(next);
    this.onToast?.(`Rychlost přehrávání: ${this._formatRate(next)}`);
  }

  playVoiceSample(presetId) {
    // Opětovné kliknutí na právě hrající ukázku ji zastaví
    if (this.activeSampleId === presetId && this.sampleAudio) {
      this.stopVoiceSample();
      return;
    }

    this.stopVoiceSample();
    if (this.isPlaying()) {
      this.pause();
    }

    const preset = getVoicePreset(presetId);
    const audio = new Audio(`${preset.sampleFile}?v=2`);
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
      this.onToast?.(`Ukázka hlasu „${preset.shortLabel}“ není v balíčku dostupná.`);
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
    this.audio.playbackRate = safeRate;
    this.speedBtn.textContent = this._formatRate(safeRate);
  }

  _formatRate(rate) {
    return Number.isInteger(rate) ? `${rate}.0×` : `${rate}×`;
  }

  _getDuration() {
    if (Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
      return this.audio.duration;
    }
    return Number(this.edition?.audio?.duration_sec) || 0;
  }

  _isChapterEnabled(chapterId) {
    if (chapterId === 'intro' || chapterId === 'outro') return true;
    const secCfg = this.getSettings().sections?.[chapterId];
    return secCfg ? Boolean(secCfg.audio) : true;
  }

  _handleChapterTrackingAndSkip(currentSec) {
    if (!this.chapters.length) return;

    const current = this.chapters.find(
      (c) => currentSec >= c.start_sec - 0.15 && currentSec < c.end_sec - 0.1
    );
    if (!current) return;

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
    if (chapter) {
      this.chapterEl.textContent = `Právě hraje: ${chapter.label}`;
    }
    this.onChapterChange?.(chapter);
    this._updateMediaSessionMetadata(chapter);
  }

  _updatePlayUi(playing) {
    this.miniPlaySvg.innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    }
    this.onPlaybackStateChange?.(playing);
  }

  _updateMediaSessionMetadata(activeChapter = null) {
    if (!('mediaSession' in navigator) || !this.edition) return;

    const displayDate = this.edition.display_date || this.edition.date || '';
    const voiceName = this.edition.audio?.voice_label || 'Přehled HN';
    const artistLine = activeChapter
      ? `${activeChapter.label} · ${voiceName}`
      : `${voiceName} · Ranní ekonomický briefing`;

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

    const position = Math.min(duration, Math.max(0, this.audio.currentTime || 0));
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: this.audio.playbackRate || 1.0,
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
    if (!key) return;
    try {
      const saved = Number(localStorage.getItem(key) || '0');
      const dur = this._getDuration();
      if (saved > 5 && dur > 0 && saved < dur - 8) {
        this.audio.currentTime = saved;
        this.seekEl.value = String(saved);
        this.curTimeEl.textContent = formatTime(saved);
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
