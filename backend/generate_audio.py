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

from config import AUDIO_DIR, BACKEND_DIR, SECTION_META, resolve_voice_preset

logger = logging.getLogger(__name__)

PAUSE_MS_BETWEEN_CHAPTERS = 450


async def _synthesize_segment(
    text: str,
    voice: str,
    output_path: Path,
    rate: str = "+0%",
    pitch: str = "+0Hz",
) -> float:
    """Vygeneruje jeden MP3 segment přes edge-tts (včetně rate a pitch) a vrátí jeho délku v sekundách."""
    communicate = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
    await communicate.save(str(output_path))
    if not output_path.exists() or output_path.stat().st_size < 1000:
        raise RuntimeError(f"edge-tts vygeneroval prázdný audio soubor pro hlas {voice}.")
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

    with output_path.open("wb") as out_f:
        for seg in segment_paths:
            out_f.write(seg.read_bytes())


async def _generate_all_segments_async(
    briefing: dict[str, Any],
    settings: dict[str, Any],
    date_str: str,
    preset: dict[str, str],
) -> dict[str, Any]:
    tmp_dir = BACKEND_DIR / ".tmp_audio" / date_str
    tmp_dir.mkdir(parents=True, exist_ok=True)

    sections_cfg = settings.get("sections", {})
    speech_blocks: list[tuple[str, str, str]] = []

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
        logger.info(
            "Syntetizuji kapitolu '%s' (%d znaků, %s [%s, rate=%s, pitch=%s])…",
            chap_id,
            len(text),
            preset["id"],
            preset["voice"],
            preset["rate"],
            preset["pitch"],
        )
        duration = await _synthesize_segment(
            text=text,
            voice=preset["voice"],
            output_path=seg_path,
            rate=preset["rate"],
            pitch=preset["pitch"],
        )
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
    archive_mp3 = AUDIO_DIR / f"{date_str}.mp3"
    latest_mp3 = AUDIO_DIR / "latest.mp3"

    _merge_mp3_files(segment_paths, archive_mp3)
    shutil.copy2(archive_mp3, latest_mp3)

    final_duration = float(MP3(str(archive_mp3)).info.length)
    file_size_kb = round(archive_mp3.stat().st_size / 1024.0, 1)

    shutil.rmtree(tmp_dir, ignore_errors=True)

    return {
        "ready": True,
        "file": f"data/audio/{date_str}.mp3",
        "latest_file": "data/audio/latest.mp3",
        "voice": preset["id"],
        "tts_voice": preset["voice"],
        "voice_label": preset["label"],
        "rate": preset["rate"],
        "pitch": preset["pitch"],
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
    """Synchronní vstupní bod pro vygenerování ranního MP3 (archivní i latest.mp3) a časových kapitol."""
    preset = resolve_voice_preset(voice_override or settings.get("voice"))
    return asyncio.run(_generate_all_segments_async(briefing, settings, date_str, preset))
