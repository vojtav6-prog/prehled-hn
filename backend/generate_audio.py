"""Generování plynulých českých MP3 briefingů pro VŠECHNY 4 hlasy najednou přes edge-tts.

Každý hlas dostane vlastní MP3 (data/audio/YYYY-MM-DD_<voice>.mp3 i data/audio/latest_<voice>.mp3)
a přesné časové značky kapitol, takže uživatel může přepínat hlasy instantně za běhu.
"""

from __future__ import annotations

import asyncio
import logging
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import edge_tts
from mutagen.mp3 import MP3

from config import (
    AUDIO_DIR,
    BACKEND_DIR,
    SECTION_META,
    VOICE_ORDER,
    VOICE_PRESETS,
    resolve_voice_preset,
)

logger = logging.getLogger(__name__)

# Krátká svižná pauza mezi hlavními kapitolami (200 ms)
PAUSE_MS_BETWEEN_CHAPTERS = 200

CLEAN_DASH_RE = re.compile(r"\s*[—–]\s*|\s+-\s+")
CLEAN_COLON_RE = re.compile(r"\s*:\s*")
CLEAN_WS_RE = re.compile(r"\s+")


def _prepare_smooth_tts_text(raw: str) -> str:
    """Sloučí věty do jednoho plynulého bloku bez zbytečných dlouhých pauz na pomlčkách a odstavcích."""
    text = (raw or "").replace("\r\n", " ").replace("\n", " ")
    text = CLEAN_DASH_RE.sub(", ", text)
    text = CLEAN_COLON_RE.sub(", ", text)
    text = text.replace(";", ",")
    text = CLEAN_WS_RE.sub(" ", text).strip()
    return text


async def _synthesize_segment(
    text: str,
    voice: str,
    output_path: Path,
    rate: str = "+8%",
    pitch: str = "+0Hz",
) -> float:
    """Vygeneruje jeden plynulý MP3 segment přes edge-tts a zkrátí případné dlouhé tiché mezery."""
    smooth_text = _prepare_smooth_tts_text(text)
    raw_path = output_path.with_suffix(".raw.mp3")
    communicate = edge_tts.Communicate(text=smooth_text, voice=voice, rate=rate, pitch=pitch)
    await communicate.save(str(raw_path))

    if not raw_path.exists() or raw_path.stat().st_size < 1000:
        raise RuntimeError(f"edge-tts vygeneroval prázdný audio soubor pro hlas {voice}.")

    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        # Zkrátí zdlouhavé pauzy ticha (>0.28 s) mezi větami pro plynulejší zpravodajský rytmus
        cmd = [
            ffmpeg,
            "-y",
            "-i",
            str(raw_path),
            "-af",
            "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-42dB,"
            "silenceremove=stop_periods=-1:stop_duration=0.28:stop_threshold=-42dB",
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
        if res.returncode == 0 and output_path.exists() and output_path.stat().st_size > 800:
            raw_path.unlink(missing_ok=True)
        else:
            raw_path.replace(output_path)
    else:
        raw_path.replace(output_path)

    audio_info = MP3(str(output_path))
    return float(audio_info.info.length)


def _create_silence_mp3(duration_ms: int, output_path: Path) -> bool:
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
        "-c:a",
        "libmp3lame",
        "-b:a",
        "64k",
        str(output_path),
    ]
    res = subprocess.run(cmd, capture_output=True, check=False)
    return res.returncode == 0 and output_path.exists()


def _merge_mp3_files(segment_paths: list[Path], output_path: Path) -> None:
    """Spojí MP3 segmenty do jednoho souboru s validní délkou."""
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
            concat_list.unlink(missing_ok=True)

    with output_path.open("wb") as out_f:
        for seg in segment_paths:
            out_f.write(seg.read_bytes())


def _build_speech_blocks(briefing: dict[str, Any], settings: dict[str, Any]) -> list[tuple[str, str, str]]:
    sections_cfg = settings.get("sections", {})
    speech_blocks: list[tuple[str, str, str]] = []

    intro_text = _prepare_smooth_tts_text(briefing.get("intro_audio") or "")
    if intro_text:
        speech_blocks.append(("intro", "Úvod", intro_text))

    for sec in briefing.get("sections", []):
        sec_id = sec["id"]
        sec_cfg = sections_cfg.get(sec_id, {"audio": True})
        if not sec_cfg.get("audio", True):
            logger.info("Sekce '%s' je v nastavení vypnuta pro audio – vynechávám.", sec_id)
            continue
        script = _prepare_smooth_tts_text(sec.get("audio_script") or "")
        if not script:
            continue
        label = SECTION_META.get(sec_id, {}).get("label", sec.get("label", sec_id))
        spoken = f"{label}. {script}"
        speech_blocks.append((sec_id, label, spoken))

    outro_text = _prepare_smooth_tts_text(briefing.get("outro_audio") or "")
    if outro_text:
        speech_blocks.append(("outro", "Závěr", outro_text))

    if not speech_blocks:
        raise RuntimeError("Žádná sekce nemá povolené audio nebo text pro syntézu řeči.")

    return speech_blocks


async def _generate_single_voice_async(
    speech_blocks: list[tuple[str, str, str]],
    date_str: str,
    preset: dict[str, str],
) -> dict[str, Any]:
    voice_id = preset["id"]
    tmp_dir = BACKEND_DIR / ".tmp_audio" / f"{date_str}_{voice_id}"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    silence_path = tmp_dir / "silence.mp3"
    has_silence = _create_silence_mp3(PAUSE_MS_BETWEEN_CHAPTERS, silence_path)
    silence_dur = float(MP3(str(silence_path)).info.length) if has_silence else 0.0

    segment_paths: list[Path] = []
    chapters: list[dict[str, Any]] = []
    cursor_sec = 0.0

    for idx, (chap_id, chap_label, text) in enumerate(speech_blocks):
        seg_path = tmp_dir / f"{idx:02d}_{chap_id}.mp3"
        logger.info("Syntetizuji [%s] kapitolu '%s' (%d znaků)…", voice_id, chap_id, len(text))
        duration = await _synthesize_segment(
            text=text,
            voice=preset["voice"],
            output_path=seg_path,
            rate=preset["rate"],
            pitch=preset["pitch"],
        )
        chapters.append(
            {
                "id": chap_id,
                "label": chap_label,
                "start_sec": round(cursor_sec, 2),
                "end_sec": round(cursor_sec + duration, 2),
            }
        )
        segment_paths.append(seg_path)
        cursor_sec += duration

        if has_silence and idx < len(speech_blocks) - 1:
            segment_paths.append(silence_path)
            cursor_sec += silence_dur

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    archive_mp3 = AUDIO_DIR / f"{date_str}_{voice_id}.mp3"
    latest_mp3 = AUDIO_DIR / f"latest_{voice_id}.mp3"

    _merge_mp3_files(segment_paths, archive_mp3)
    shutil.copy2(archive_mp3, latest_mp3)

    final_duration = float(MP3(str(archive_mp3)).info.length)
    file_size_kb = round(archive_mp3.stat().st_size / 1024.0, 1)

    shutil.rmtree(tmp_dir, ignore_errors=True)

    return {
        "id": voice_id,
        "ready": True,
        "file": f"data/audio/{date_str}_{voice_id}.mp3",
        "latest_file": f"data/audio/latest_{voice_id}.mp3",
        "tts_voice": preset["voice"],
        "voice_label": preset["label"],
        "short_label": preset["short_label"],
        "rate": preset["rate"],
        "pitch": preset["pitch"],
        "duration_sec": round(final_duration, 1),
        "size_kb": file_size_kb,
        "chapters": chapters,
    }


async def _generate_all_voices_async(
    briefing: dict[str, Any],
    settings: dict[str, Any],
    date_str: str,
    default_voice_id: str,
    only_voices: list[str] | None = None,
) -> dict[str, Any]:
    speech_blocks = _build_speech_blocks(briefing, settings)
    voice_ids = only_voices or VOICE_ORDER

    variants: dict[str, dict[str, Any]] = {}
    for vid in voice_ids:
        preset = VOICE_PRESETS[vid]
        variants[vid] = await _generate_single_voice_async(speech_blocks, date_str, preset)

    primary_id = default_voice_id if default_voice_id in variants else next(iter(variants))
    primary = variants[primary_id]

    # Zachováme i zpětně kompatibilní data/audio/latest.mp3 pro výchozí hlas
    shutil.copy2(AUDIO_DIR / f"{date_str}_{primary_id}.mp3", AUDIO_DIR / "latest.mp3")

    return {
        "ready": True,
        "default_voice": primary_id,
        "voice": primary_id,
        "tts_voice": primary["tts_voice"],
        "voice_label": primary["voice_label"],
        "file": primary["file"],
        "latest_file": primary["latest_file"],
        "duration_sec": primary["duration_sec"],
        "size_kb": primary["size_kb"],
        "chapters": primary["chapters"],
        "variants": variants,
    }


def generate_briefing_audio(
    briefing: dict[str, Any],
    settings: dict[str, Any],
    date_str: str,
    voice_override: str | None = None,
    only_voices: list[str] | None = None,
) -> dict[str, Any]:
    """Vygeneruje MP3 soubory pro všechny 4 hlasy (YYYY-MM-DD_<voice>.mp3 i latest_<voice>.mp3)."""
    default_preset = resolve_voice_preset(voice_override or settings.get("voice"))
    return asyncio.run(
        _generate_all_voices_async(
            briefing=briefing,
            settings=settings,
            date_str=date_str,
            default_voice_id=default_preset["id"],
            only_voices=only_voices,
        )
    )
