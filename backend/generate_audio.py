"""Generování přirozeného českého MP3 audia zdarma přes Microsoft edge-tts + časové kapitoly."""

from __future__ import annotations

import asyncio
import logging
import shutil
import subprocess
from pathlib import Path
from typing import Any

import edge_tts
from mutagen.mp3 import MP3

from config import AUDIO_DIR, BACKEND_DIR, SECTION_META, VOICE_OPTIONS

logger = logging.getLogger(__name__)

DEFAULT_VOICE = "cs-CZ-AntoninNeural"
PAUSE_MS_BETWEEN_CHAPTERS = 450


async def _synthesize_segment(text: str, voice: str, output_path: Path, rate: str = "+0%") -> float:
    """Vygeneruje jeden MP3 segment přes edge-tts a vrátí jeho přesnou délku v sekundách."""
    communicate = edge_tts.Communicate(text=text, voice=voice, rate=rate)
    await communicate.save(str(output_path))
    audio_info = MP3(str(output_path))
    return float(audio_info.info.length)


def _create_silence_mp3(duration_ms: int, output_path: Path) -> bool:
    """Vytvoří krátký tichý MP3 předěl pomocí ffmpeg (pokud je dostupný)."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return False
    cmd = [
        ffmpeg,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=24000:cl=mono",
        "-t",
        f"{duration_ms / 1000.0:.3f}",
        "-q:a",
        "9",
        "-acodec",
        "libmp3lame",
        "-b:a",
        "48k",
        str(output_path),
    ]
    res = subprocess.run(cmd, capture_output=True, check=False)
    return res.returncode == 0 and output_path.exists()


def _merge_mp3_files(segment_paths: list[Path], output_path: Path) -> None:
    """Spojí MP3 segmenty do jednoho souboru s validní hlavičkou délky (ffmpeg nebo čistý Python)."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg = shutil.which("ffmpeg")

    if ffmpeg:
        concat_list = output_path.parent / f".concat_{output_path.stem}.txt"
        try:
            lines = [f"file '{p.resolve().as_posix()}'" for p in segment_paths]
            concat_list.write_text("\n".join(lines), encoding="utf-8")
            cmd = [
                ffmpeg,
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c:a",
                "libmp3lame",
                "-b:a",
                "64k",
                "-ar",
                "24000",
                "-ac",
                "1",
                str(output_path),
            ]
            res = subprocess.run(cmd, capture_output=True, check=False)
            if res.returncode == 0 and output_path.exists():
                return
            logger.warning("ffmpeg merge vrátil chybu, přepínám na přímé spojení MP3 rámců.")
        finally:
            if concat_list.exists():
                concat_list.unlink()

    # Záložní čistě Python řešení: edge-tts vrací jednotný 24kHz/48kbps mono MP3 stream
    with output_path.open("wb") as out_f:
        for seg in segment_paths:
            out_f.write(seg.read_bytes())


async def _generate_all_segments_async(
    briefing: dict[str, Any],
    settings: dict[str, Any],
    date_str: str,
    voice: str,
) -> dict[str, Any]:
    tmp_dir = BACKEND_DIR / ".tmp_audio" / date_str
    tmp_dir.mkdir(parents=True, exist_ok=True)

    sections_cfg = settings.get("sections", {})
    speech_blocks: list[tuple[str, str, str]] = []  # (chapter_id, label, text)

    intro_text = (briefing.get("intro_audio") or "").strip()
    if intro_text:
        speech_blocks.append(("intro", "Úvod", intro_text))

    for sec in briefing.get("sections", []):
        sec_id = sec["id"]
        sec_cfg = sections_cfg.get(sec_id, {"audio": True})
        if not sec_cfg.get("audio", True):
            logger.info("Sekce '%s' je v nastavení vypnuta pro audio – vynechávám z MP3.", sec_id)
            continue
        script = (sec.get("audio_script") or "").strip()
        if not script:
            continue
        label = SECTION_META.get(sec_id, {}).get("label", sec.get("label", sec_id))
        # Přirozený přechodový název sekce pro posluchače
        spoken = f"{label}. {script}"
        speech_blocks.append((sec_id, label, spoken))

    outro_text = (briefing.get("outro_audio") or "").strip()
    if outro_text:
        speech_blocks.append(("outro", "Závěr", outro_text))

    if not speech_blocks:
        raise RuntimeError("Žádná sekce nemá povolené audio nebo text pro syntézu řeči.")

    silence_path = tmp_dir / "silence.mp3"
    has_silence = _create_silence_mp3(PAUSE_MS_BETWEEN_CHAPTERS, silence_path)
    silence_dur = float(MP3(str(silence_path)).info.length) if has_silence else 0.0

    segment_paths: list[Path] = []
    chapters: list[dict[str, Any]] = []
    cursor_sec = 0.0

    for idx, (chap_id, chap_label, text) in enumerate(speech_blocks):
        seg_path = tmp_dir / f"{idx:02d}_{chap_id}.mp3"
        logger.info("Syntetizuji audio kapitolu '%s' (%d znaků, hlas %s)…", chap_id, len(text), voice)
        duration = await _synthesize_segment(text=text, voice=voice, output_path=seg_path)
        start_sec = round(cursor_sec, 2)
        end_sec = round(cursor_sec + duration, 2)
        chapters.append(
            {
                "id": chap_id,
                "label": chap_label,
                "start_sec": start_sec,
                "end_sec": end_sec,
            }
        )
        segment_paths.append(seg_path)
        cursor_sec += duration

        if has_silence and idx < len(speech_blocks) - 1:
            segment_paths.append(silence_path)
            cursor_sec += silence_dur

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    final_mp3 = AUDIO_DIR / f"{date_str}.mp3"
    _merge_mp3_files(segment_paths, final_mp3)

    final_duration = float(MP3(str(final_mp3)).info.length)
    file_size_kb = round(final_mp3.stat().st_size / 1024.0, 1)

    # Úklid dočasných segmentů
    shutil.rmtree(tmp_dir, ignore_errors=True)

    return {
        "file": f"data/audio/{date_str}.mp3",
        "voice": voice,
        "voice_label": VOICE_OPTIONS.get(voice, voice),
        "duration_sec": round(final_duration, 1),
        "size_kb": file_size_kb,
        "chapters": chapters,
    }


def generate_briefing_audio(
    briefing: dict[str, Any],
    settings: dict[str, Any],
    date_str: str,
    voice_override: str | None = None,
) -> dict[str, Any]:
    """Synchronní vstupní bod pro vygenerování ranního MP3 a časových kapitol."""
    voice = voice_override or settings.get("voice") or DEFAULT_VOICE
    if voice not in VOICE_OPTIONS:
        logger.warning("Neznámý hlas '%s', používám výchozí %s.", voice, DEFAULT_VOICE)
        voice = DEFAULT_VOICE

    return asyncio.run(_generate_all_segments_async(briefing, settings, date_str, voice))
