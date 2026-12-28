"""Hlavní orchestrátor ranního generování pro Přehled HN."""

from __future__ import annotations

import argparse
import json
import logging
import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from config import (
    ARCHIVE_DIR,
    AUDIO_DIR,
    DATA_DIR,
    LEGACY_VOICE_ALIASES,
    PRAGUE_TZ,
    VOICE_PRESETS,
    load_settings,
)
from fetch_markets import fetch_market_snapshot
from fetch_news import fetch_all_news
from generate_audio import generate_briefing_audio
from generate_briefing import generate_briefing
from notify import send_morning_notification

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
)
logger = logging.getLogger("prehled_hn")

DATE_PREFIX_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})(?:_.*)?$")


def _cleanup_old_audio(retention_days: int, keep_date: str) -> None:
    """Smaže archivní MP3 soubory starší než retention_days (latest*.mp3 a JSON archiv zůstávají)."""
    if not AUDIO_DIR.exists() or retention_days <= 0:
        return

    cutoff = datetime.now(PRAGUE_TZ).date() - timedelta(days=retention_days)
    for mp3_file in AUDIO_DIR.glob("*.mp3"):
        if mp3_file.stem.startswith("latest"):
            continue
        match = DATE_PREFIX_RE.match(mp3_file.stem)
        if not match:
            continue
        date_part = match.group(1)
        if date_part == keep_date:
            continue
        try:
            file_date = datetime.strptime(date_part, "%Y-%m-%d").date()
        except ValueError:
            continue
        if file_date < cutoff:
            logger.info("Mažu staré audio %s (starší než %d dní).", mp3_file.name, retention_days)
            mp3_file.unlink(missing_ok=True)


def _rebuild_archive_index() -> list[dict[str, Any]]:
    """Sestaví data/archive/index.json ze všech dostupných denních vydání."""
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    entries: list[dict[str, Any]] = []

    for json_file in sorted(ARCHIVE_DIR.glob("????-??-??.json"), reverse=True):
        try:
            data = json.loads(json_file.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("Přeskakuji poškozený archiv %s: %s", json_file.name, exc)
            continue

        date_str = data.get("date", json_file.stem)
        audio_info = data.get("audio", {})
        audio_rel = audio_info.get("file", "")
        variants = audio_info.get("variants", {})
        any_variant_exists = any(
            (DATA_DIR.parent / v.get("file", "")).exists()
            for v in variants.values()
            if isinstance(v, dict) and v.get("file")
        )
        audio_ready = bool(
            audio_info.get("ready", True)
            and (any_variant_exists or (audio_rel and (DATA_DIR.parent / audio_rel).exists()))
        )

        entries.append(
            {
                "date": date_str,
                "display_date": data.get("display_date", date_str),
                "edition_headline": data.get("edition_headline", ""),
                "edition_teaser": data.get("edition_teaser", ""),
                "duration_sec": audio_info.get("duration_sec", 0),
                "voice_label": audio_info.get("voice_label", ""),
                "voices_count": len(variants) if variants else (1 if audio_ready else 0),
                "has_audio": audio_ready,
                "file": f"data/archive/{date_str}.json",
            }
        )

    index_path = ARCHIVE_DIR / "index.json"
    index_path.write_text(
        json.dumps({"updated_at": datetime.now(PRAGUE_TZ).isoformat(), "editions": entries}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return entries


def run_pipeline(
    voice_override: str | None = None,
    length_override: str | None = None,
    skip_notify: bool = False,
) -> Path:
    settings = load_settings()
    now_prague = datetime.now(PRAGUE_TZ)
    date_str = now_prague.strftime("%Y-%m-%d")
    display_date = now_prague.strftime("%d.%m.%Y")

    logger.info("=== Spouštím generování Přehled HN pro %s ===", display_date)

    # 1. Sběr zpráv (RSS + fallbacky s prioritou pro nemovitosti a stavebnictví)
    news_bundle = fetch_all_news()
    logger.info("Sesbíráno %d unikátních zpráv z %d zdrojů.", news_bundle["count"], len(news_bundle["active_sources"]))

    # 2. Vizuální tržní přehled (ČNB + Pražská burza)
    markets = fetch_market_snapshot(settings.get("market_tickers", []))

    # 3. Analytický briefing přes Gemini API (Nemovitosti jako 1. hlavní téma, 5–6 min)
    length_key = length_override or settings.get("briefing_length", "standard")
    briefing = generate_briefing(news_bundle, length_key=length_key)

    # 4. Vygenerování samostatných MP3 souborů pro všechny 4 hlasy najednou
    audio_meta = generate_briefing_audio(
        briefing=briefing,
        settings=settings,
        date_str=date_str,
        voice_override=voice_override,
    )

    # 5. Sestavení výsledného vydání
    edition_payload: dict[str, Any] = {
        "schema_version": 3,
        "is_live": True,
        "date": date_str,
        "display_date": display_date,
        "generated_at": now_prague.isoformat(),
        "edition_headline": briefing["edition_headline"],
        "edition_teaser": briefing["edition_teaser"],
        "length_profile": briefing["length_profile"],
        "spoken_word_count": briefing.get("spoken_word_count", 0),
        "ai_model": briefing["model"],
        "sources_used": news_bundle["active_sources"],
        "sources_skipped": news_bundle["skipped_sources"],
        "articles_analyzed": news_bundle["count"],
        "markets": markets,
        "audio": audio_meta,
        "intro_audio": briefing["intro_audio"],
        "outro_audio": briefing["outro_audio"],
        "sections": briefing["sections"],
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)

    archive_file = ARCHIVE_DIR / f"{date_str}.json"
    latest_file = DATA_DIR / "latest.json"

    serialized = json.dumps(edition_payload, ensure_ascii=False, indent=2)
    archive_file.write_text(serialized, encoding="utf-8")
    latest_file.write_text(serialized, encoding="utf-8")

    # 6. Úklid starých MP3 a přegenerování archivu
    _cleanup_old_audio(int(settings.get("retention_days", 14)), keep_date=date_str)
    _rebuild_archive_index()

    # 7. Ranní push notifikace přes ntfy.sh
    if not skip_notify:
        send_morning_notification(edition_payload, ntfy_topic=settings.get("ntfy_topic"))

    logger.info(
        "=== Hotovo! Výstup uložen do %s (4 hlasy, výchozí délka: %.0fs, %d slov) ===",
        latest_file,
        audio_meta["duration_sec"],
        briefing.get("spoken_word_count", 0),
    )
    return latest_file


def main() -> None:
    valid_voices = list(VOICE_PRESETS.keys()) + list(LEGACY_VOICE_ALIASES.keys())
    parser = argparse.ArgumentParser(description="Generátor ranního briefingu Přehled HN")
    parser.add_argument("--voice", choices=valid_voices, default=None, help="Výchozí hlas vydání")
    parser.add_argument("--length", choices=["short", "standard", "deep"], default=None)
    parser.add_argument("--skip-notify", action="store_true", help="Neodesílat ntfy.sh notifikaci")
    args = parser.parse_args()

    run_pipeline(
        voice_override=args.voice,
        length_override=args.length,
        skip_notify=args.skip_notify,
    )


if __name__ == "__main__":
    main()
