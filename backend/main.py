"""Hlavní orchestrátor ranního generování pro Přehled HN.

- Sbírá čerstvé RSS zprávy a tržní data (ČNB + Pražská burza)
- Generuje hloubkový briefing podle procentuálních priorit témat
- Generuje 2 samostatné MP3 soubory pro hlas Antonín (svižný a hlubší)
- Automaticky maže archivní JSON i MP3 soubory starší než 5 dní
- Odesílá nativní Web Push notifikaci všem členům rodiny (PUSH_SUBSCRIPTIONS)
"""

from __future__ import annotations

import argparse
import json
import logging
import re
import tempfile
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
STAGE_CACHE_PATH = Path(tempfile.gettempdir()) / "prehled_hn_stage.json"


def _save_stage_cache(payload: dict[str, Any]) -> None:
    STAGE_CACHE_PATH.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _load_stage_cache() -> dict[str, Any]:
    if not STAGE_CACHE_PATH.exists():
        raise RuntimeError(f"Chybí mezivýsledek předchozí fáze ({STAGE_CACHE_PATH}). Spusťte nejprve --stage fetch.")
    return json.loads(STAGE_CACHE_PATH.read_text(encoding="utf-8"))


def _step_fetch(now_prague: datetime, display_date: str) -> tuple[dict[str, Any], dict[str, Any]]:
    news_bundle = fetch_all_news()
    logger.info("Sesbíráno %d unikátních zpráv z %d zdrojů.", news_bundle["count"], len(news_bundle["active_sources"]))

    try:
        markets = fetch_market_snapshot()
    except Exception as exc:
        logger.warning("Stažení tržních dat selhalo – pokračuji s prázdným tržním přehledem: %s", exc)
        markets = {
            "as_of": now_prague.isoformat(),
            "cnb_date": display_date,
            "audio_excluded": True,
            "groups": [],
            "items": [],
            "notable_movers": [],
            "currencies": [],
            "stocks": [],
        }
    return news_bundle, markets


def _step_audio_and_save(
    *,
    settings: dict[str, Any],
    now_prague: datetime,
    date_str: str,
    display_date: str,
    news_bundle: dict[str, Any],
    markets: dict[str, Any],
    briefing: dict[str, Any],
    voice_override: str | None = None,
) -> tuple[Path, dict[str, Any], dict[str, Any]]:
    audio_meta = generate_briefing_audio(
        briefing=briefing,
        settings=settings,
        date_str=date_str,
        voice_override=voice_override,
    )

    edition_payload: dict[str, Any] = {
        "schema_version": 5,
        "is_live": True,
        "date": date_str,
        "display_date": display_date,
        "generated_at": now_prague.isoformat(),
        "edition_headline": briefing["edition_headline"],
        "edition_teaser": briefing["edition_teaser"],
        "length_profile": briefing["length_profile"],
        "topic_weights": briefing.get("topic_weights", settings.get("topic_weights")),
        "spoken_word_count": briefing.get("spoken_word_count", 0),
        "ai_model": briefing["model"],
        "sources_used": news_bundle["active_sources"],
        "sources_skipped": news_bundle["skipped_sources"],
        "articles_analyzed": news_bundle["count"],
        "markets": markets,
        "investment_opportunity": briefing.get("investment_opportunity"),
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

    retention_days = int(settings.get("retention_days", 5))
    _cleanup_old_archive_and_audio(retention_days=retention_days, keep_date=date_str)
    _rebuild_archive_index(max_entries=retention_days)
    return latest_file, edition_payload, audio_meta


def _step_notify(edition_payload: dict[str, Any]) -> None:
    try:
        push_result = send_morning_notification(edition_payload)
        logger.info("Web Push výsledek: %s", push_result)
    except Exception as exc:
        logger.warning("Odeslání Web Push notifikací selhalo (vydání zůstává uloženo): %s", exc)


def _cleanup_old_archive_and_audio(retention_days: int, keep_date: str) -> None:
    """Automaticky smaže archivní data/archive/*.json i data/audio/*.mp3 starší než retention_days (výchozí 5 dní)."""
    if retention_days <= 0:
        return

    today = datetime.now(PRAGUE_TZ).date()
    cutoff = today - timedelta(days=retention_days)

    # 1. Úklid starých MP3 souborů (latest*.mp3 a dnešní vydání vždy zachováme)
    if AUDIO_DIR.exists():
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

    # 2. Úklid starých archivních JSON souborů (index.json a dnešní vydání vždy zachováme)
    if ARCHIVE_DIR.exists():
        for json_file in ARCHIVE_DIR.glob("????-??-??.json"):
            if json_file.stem == keep_date:
                continue
            try:
                file_date = datetime.strptime(json_file.stem, "%Y-%m-%d").date()
            except ValueError:
                continue
            if file_date < cutoff:
                logger.info("Mažu starý archiv %s (starší než %d dní).", json_file.name, retention_days)
                json_file.unlink(missing_ok=True)


def _rebuild_archive_index(max_entries: int = 5) -> list[dict[str, Any]]:
    """Sestaví data/archive/index.json nejvýše za posledních 5 dostupných dnů."""
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    entries: list[dict[str, Any]] = []

    for json_file in sorted(ARCHIVE_DIR.glob("????-??-??.json"), reverse=True)[:max_entries]:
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
    stage: str = "all",
) -> Path:
    settings = load_settings()
    now_prague = datetime.now(PRAGUE_TZ)
    date_str = now_prague.strftime("%Y-%m-%d")
    display_date = now_prague.strftime("%d.%m.%Y")
    latest_file = DATA_DIR / "latest.json"

    if stage == "fetch":
        logger.info("=== [Fáze 1/4] Stahuji zprávy a tržní data pro %s ===", display_date)
        news_bundle, markets = _step_fetch(now_prague, display_date)
        _save_stage_cache(
            {
                "date_str": date_str,
                "display_date": display_date,
                "now_iso": now_prague.isoformat(),
                "news_bundle": news_bundle,
                "markets": markets,
            }
        )
        return STAGE_CACHE_PATH

    if stage == "briefing":
        logger.info("=== [Fáze 2/4] Generuji analytický briefing a investiční příležitost ===")
        cache = _load_stage_cache()
        length_key = length_override or settings.get("briefing_length", "standard")
        briefing = generate_briefing(
            cache["news_bundle"],
            length_key=length_key,
            topic_weights=settings.get("topic_weights"),
            markets=cache["markets"],
        )
        cache["briefing"] = briefing
        _save_stage_cache(cache)
        return STAGE_CACHE_PATH

    if stage == "audio":
        logger.info("=== [Fáze 3/4] Syntetizuji audio Antonín a ukládám vydání ===")
        cache = _load_stage_cache()
        dt = datetime.fromisoformat(cache["now_iso"]) if cache.get("now_iso") else now_prague
        latest_file, _, audio_meta = _step_audio_and_save(
            settings=settings,
            now_prague=dt,
            date_str=cache.get("date_str", date_str),
            display_date=cache.get("display_date", display_date),
            news_bundle=cache["news_bundle"],
            markets=cache["markets"],
            briefing=cache["briefing"],
            voice_override=voice_override,
        )
        logger.info(
            "=== Audio a data uložena do %s (délka %.0fs, %d slov) ===",
            latest_file,
            audio_meta["duration_sec"],
            cache["briefing"].get("spoken_word_count", 0),
        )
        return latest_file

    if stage == "notify":
        logger.info("=== [Fáze 4/4] Odesílám ranní Web Push notifikace ===")
        if skip_notify:
            logger.info("Notifikace přeskočeny (--skip-notify).")
            return latest_file
        if not latest_file.exists():
            logger.warning("Soubor %s neexistuje, notifikace přeskočeny.", latest_file)
            return latest_file
        edition_payload = json.loads(latest_file.read_text(encoding="utf-8"))
        _step_notify(edition_payload)
        return latest_file

    logger.info("=== Spouštím kompletní generování Přehled HN pro %s ===", display_date)
    news_bundle, markets = _step_fetch(now_prague, display_date)
    length_key = length_override or settings.get("briefing_length", "standard")
    briefing = generate_briefing(
        news_bundle,
        length_key=length_key,
        topic_weights=settings.get("topic_weights"),
        markets=markets,
    )
    latest_file, edition_payload, audio_meta = _step_audio_and_save(
        settings=settings,
        now_prague=now_prague,
        date_str=date_str,
        display_date=display_date,
        news_bundle=news_bundle,
        markets=markets,
        briefing=briefing,
        voice_override=voice_override,
    )
    if not skip_notify:
        _step_notify(edition_payload)

    logger.info(
        "=== Hotovo! Výstup uložen do %s (2 hlasy Antonín, výchozí délka: %.0fs, %d slov) ===",
        latest_file,
        audio_meta["duration_sec"],
        briefing.get("spoken_word_count", 0),
    )
    return latest_file


def main() -> None:
    valid_voices = list(VOICE_PRESETS.keys()) + list(LEGACY_VOICE_ALIASES.keys())
    parser = argparse.ArgumentParser(description="Generátor ranního briefingu Přehled HN")
    parser.add_argument("--voice", choices=valid_voices, default=None, help="Výchozí varianta hlasu Antonín")
    parser.add_argument("--length", choices=["short", "standard", "deep"], default=None)
    parser.add_argument("--skip-notify", action="store_true", help="Neodesílat Web Push notifikaci")
    parser.add_argument(
        "--stage",
        choices=["all", "fetch", "briefing", "audio", "notify"],
        default="all",
        help="Spustit jen vybranou fázi nebo celý běh (all)",
    )
    args = parser.parse_args()

    run_pipeline(
        voice_override=args.voice,
        length_override=args.length,
        skip_notify=args.skip_notify,
        stage=args.stage,
    )


if __name__ == "__main__":
    main()
