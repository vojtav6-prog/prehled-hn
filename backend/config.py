"""Konfigurace projektu Přehled HN (4 hlasy generované denně, nemovitosti jako hlavní téma)."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parent.parent
BACKEND_DIR = ROOT_DIR / "backend"
FRONTEND_DIR = ROOT_DIR / "frontend"
CONFIG_PATH = ROOT_DIR / "config" / "settings.json"
DATA_DIR = ROOT_DIR / "data"
ARCHIVE_DIR = DATA_DIR / "archive"
AUDIO_DIR = DATA_DIR / "audio"

PRAGUE_TZ = ZoneInfo("Europe/Prague")

load_dotenv(ROOT_DIR / ".env")

# Nemovitosti a stavba jsou VŽDY první (hlavní sekce briefingu v audiu i na stránce)
SECTION_ORDER = [
    "nemovitosti_stavba",
    "makro_politika",
    "byznys_firmy",
    "investice_trhy",
    "tech_ai",
]

SECTION_META: dict[str, dict[str, str]] = {
    "nemovitosti_stavba": {
        "label": "Nemovitosti a stavba",
        "short_label": "Nemovitosti",
        "description": "Hlavní téma: ceny bytů, hypotéky, nájmy, development, stavební náklady a územní plánování",
        "icon": "building",
    },
    "makro_politika": {
        "label": "Makro a politika",
        "short_label": "Makro",
        "description": "Makroekonomie, ČNB, úrokové sazby, daně, rozpočet, EU",
        "icon": "landmark",
    },
    "byznys_firmy": {
        "label": "Byznys a firmy",
        "short_label": "Byznys",
        "description": "Hlavní zprávy z českého a světového byznysu a firem",
        "icon": "briefcase",
    },
    "investice_trhy": {
        "label": "Investice a trhy",
        "short_label": "Investice",
        "description": "Trendy na trzích, akcie, dluhopisy, strategické dopady",
        "icon": "trending-up",
    },
    "tech_ai": {
        "label": "Technologie a AI",
        "short_label": "Tech & AI",
        "description": "Technologie a AI s praktickým dopadem na práci a byznys",
        "icon": "cpu",
    },
}

VOICE_ORDER = [
    "antonin",
    "antonin_hlubsi",
    "vlasta",
    "vlasta_klidna",
]

VOICE_PRESETS: dict[str, dict[str, str]] = {
    "antonin": {
        "id": "antonin",
        "voice": "cs-CZ-AntoninNeural",
        "rate": "+8%",
        "pitch": "+0Hz",
        "label": "Antonín (mužský, svižný)",
        "short_label": "Antonín",
        "sample_file": "sample-antonin.mp3",
    },
    "antonin_hlubsi": {
        "id": "antonin_hlubsi",
        "voice": "cs-CZ-AntoninNeural",
        "rate": "+5%",
        "pitch": "-4Hz",
        "label": "Antonín (hlubší, zpravodajský)",
        "short_label": "Antonín hlubší",
        "sample_file": "sample-antonin_hlubsi.mp3",
    },
    "vlasta": {
        "id": "vlasta",
        "voice": "cs-CZ-VlastaNeural",
        "rate": "+8%",
        "pitch": "+0Hz",
        "label": "Vlasta (ženský, svižný)",
        "short_label": "Vlasta",
        "sample_file": "sample-vlasta.mp3",
    },
    "vlasta_klidna": {
        "id": "vlasta_klidna",
        "voice": "cs-CZ-VlastaNeural",
        "rate": "+5%",
        "pitch": "-3Hz",
        "label": "Vlasta (klidnější, rozhlasový)",
        "short_label": "Vlasta klidná",
        "sample_file": "sample-vlasta_klidna.mp3",
    },
}

LEGACY_VOICE_ALIASES = {
    "cs-CZ-AntoninNeural": "antonin",
    "antonin_standard": "antonin",
    "antonin_fast": "antonin",
    "antonin_news": "antonin_hlubsi",
    "cs-CZ-VlastaNeural": "vlasta",
    "vlasta_standard": "vlasta",
    "vlasta_fast": "vlasta",
    "vlasta_radio": "vlasta_klidna",
}

DEFAULT_VOICE_PRESET = "antonin"


def resolve_voice_preset(voice_key: str | None) -> dict[str, str]:
    """Převede ID hlasu (nebo starý alias) na platnou konfiguraci."""
    raw = (voice_key or "").strip()
    mapped = LEGACY_VOICE_ALIASES.get(raw, raw)
    return VOICE_PRESETS.get(mapped, VOICE_PRESETS[DEFAULT_VOICE_PRESET])


LENGTH_PROFILES = {
    "short": {
        "label": "Rychlý (~3 min)",
        "target_words": 560,
        "min_words": 470,
        "real_estate_words": "150–180 slov v hlavní sekci Nemovitosti a stavba",
        "other_section_words": "85–110 slov v každé další sekci",
        "est_minutes": 3,
    },
    "standard": {
        "label": "Standardní (5–6 min)",
        "target_words": 920,
        "min_words": 780,
        "real_estate_words": "240–290 slov v hlavní sekci Nemovitosti a stavba (2–3 podrobná témata)",
        "other_section_words": "140–175 slov v každé ze zbylých 4 sekcí",
        "est_minutes": 6,
    },
    "deep": {
        "label": "Hloubkový (~8–9 min)",
        "target_words": 1350,
        "min_words": 1120,
        "real_estate_words": "340–400 slov v hlavní sekci Nemovitosti a stavba (3 podrobná témata)",
        "other_section_words": "210–250 slov v každé ze zbylých 4 sekcí",
        "est_minutes": 9,
    },
}

RSS_SOURCES: list[dict[str, Any]] = [
    {
        "id": "reality_trh_gnews",
        "name": "Nemovitosti, byty a hypotéky ČR (Google News)",
        "url": "https://news.google.com/rss/search?q=(nemovitosti+OR+\"ceny+bytů\"+OR+hypotéky+OR+nájmy+OR+development)+Česko+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 1,
        "category_hint": "nemovitosti_stavba",
    },
    {
        "id": "stavebnictvi_planovani_gnews",
        "name": "Stavebnictví, náklady a územní plánování (Google News)",
        "url": "https://news.google.com/rss/search?q=(stavebnictví+OR+\"stavební+náklady\"+OR+\"stavební+povolení\"+OR+\"územní+plán\"+OR+developer)+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 1,
        "category_hint": "nemovitosti_stavba",
    },
    {
        "id": "hn_google_news",
        "name": "Hospodářské noviny (Google News)",
        "url": "https://news.google.com/rss/search?q=site:hn.cz+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 1,
        "category_hint": "general",
    },
    {
        "id": "ctk_ekonomika",
        "name": "ČTK České noviny – Ekonomika",
        "url": "https://www.ceskenoviny.cz/sluzby/rss/ekonomika.php",
        "priority": 1,
        "category_hint": "makro_politika",
    },
    {
        "id": "e15",
        "name": "E15.cz",
        "url": "https://www.e15.cz/rss",
        "priority": 1,
        "category_hint": "byznys_firmy",
    },
    {
        "id": "kurzy_ekonomika",
        "name": "Kurzy.cz – Ekonomika a trhy",
        "url": "https://www.kurzy.cz/zpravy/util/rss.asp",
        "priority": 2,
        "category_hint": "investice_trhy",
    },
    {
        "id": "seznam_byznys",
        "name": "Seznam Zprávy – Byznys a reality",
        "url": "https://news.google.com/rss/search?q=site:seznamzpravy.cz+(ekonomika+OR+byznys+OR+reality+OR+byty+OR+hypotéky)+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 2,
        "category_hint": "byznys_firmy",
    },
    {
        "id": "tech_ai_google_news",
        "name": "Technologie a AI byznys (Google News)",
        "url": "https://news.google.com/rss/search?q=(AI+OR+\"umělá+inteligence\"+OR+technologie)+(byznys+OR+firmy+OR+práce)+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 3,
        "category_hint": "tech_ai",
    },
]

FALLBACK_RSS_SOURCES: list[dict[str, Any]] = [
    {
        "id": "gnews_cz_business_topic",
        "name": "Google News – Byznys ČR",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 2,
        "category_hint": "general",
    },
    {
        "id": "gnews_reality_hn_e15",
        "name": "Google News – Reality HN & E15",
        "url": "https://news.google.com/rss/search?q=(site:hn.cz+OR+site:e15.cz)+(reality+OR+byty+OR+hypotéky+OR+stavba)+when:2d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 1,
        "category_hint": "nemovitosti_stavba",
    },
]

CURRENCY_CODES = ["EUR", "USD", "GBP", "CHF"]


def load_settings() -> dict[str, Any]:
    """Načte config/settings.json a doplní případné proměnné prostředí."""
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        settings: dict[str, Any] = json.load(f)

    preset = resolve_voice_preset(os.getenv("TTS_VOICE", "").strip() or settings.get("voice"))
    settings["voice"] = preset["id"]

    env_length = os.getenv("BRIEFING_LENGTH", "").strip()
    if env_length in LENGTH_PROFILES:
        settings["briefing_length"] = env_length

    env_ntfy = os.getenv("NTFY_TOPIC", "").strip()
    if env_ntfy:
        settings["ntfy_topic"] = env_ntfy

    return settings
