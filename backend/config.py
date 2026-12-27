"""Konfigurace projektu Přehled HN."""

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

SECTION_ORDER = [
    "makro_politika",
    "byznys_firmy",
    "nemovitosti_stavba",
    "investice_trhy",
    "tech_ai",
]

SECTION_META: dict[str, dict[str, str]] = {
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
    "nemovitosti_stavba": {
        "label": "Nemovitosti a stavba",
        "short_label": "Reality",
        "description": "Reality, ceny bytů, hypotéky, nájmy, stavebnictví a development",
        "icon": "building",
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

VOICE_OPTIONS = {
    "cs-CZ-AntoninNeural": "Antonín (mužský)",
    "cs-CZ-VlastaNeural": "Vlasta (ženský)",
}

LENGTH_PROFILES = {
    "short": {
        "label": "Rychlý (~2 min)",
        "target_words": 320,
        "words_per_section": "50–70 slov na sekci",
        "est_minutes": 2,
    },
    "standard": {
        "label": "Standardní (~5 min)",
        "target_words": 720,
        "words_per_section": "120–160 slov na sekci",
        "est_minutes": 5,
    },
    "deep": {
        "label": "Hloubkový (~8 min)",
        "target_words": 1150,
        "words_per_section": "200–250 slov na sekci",
        "est_minutes": 8,
    },
}

RSS_SOURCES: list[dict[str, Any]] = [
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
        "name": "Seznam Zprávy – Byznys",
        "url": "https://news.google.com/rss/search?q=site:seznamzpravy.cz+ekonomika+OR+byznys+OR+reality+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 2,
        "category_hint": "byznys_firmy",
    },
    {
        "id": "reality_google_news",
        "name": "Nemovitosti a hypotéky ČR (Google News)",
        "url": "https://news.google.com/rss/search?q=(nemovitosti+OR+hypotéky+OR+byty+OR+stavebnictví)+Česko+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 2,
        "category_hint": "nemovitosti_stavba",
    },
    {
        "id": "tech_ai_google_news",
        "name": "Technologie a AI byznys (Google News)",
        "url": "https://news.google.com/rss/search?q=(AI+OR+\"umělá+inteligence\"+OR+technologie)+(byznys+OR+firmy+OR+práce)+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 3,
        "category_hint": "tech_ai",
    },
]

# Záložní zdroje pro případ, že některé primární kanály selžou / vrátí 403
FALLBACK_RSS_SOURCES: list[dict[str, Any]] = [
    {
        "id": "gnews_cz_business_topic",
        "name": "Google News – Byznys ČR",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 2,
        "category_hint": "general",
    },
    {
        "id": "gnews_cnb_makro",
        "name": "Google News – ČNB a makroekonomie",
        "url": "https://news.google.com/rss/search?q=(ČNB+OR+inflace+OR+úrokové+sazby+OR+rozpočet)+when:1d&hl=cs&gl=CZ&ceid=CZ:cs",
        "priority": 2,
        "category_hint": "makro_politika",
    },
]

CURRENCY_CODES = ["EUR", "USD", "GBP", "CHF"]


def load_settings() -> dict[str, Any]:
    """Načte config/settings.json a doplní případné proměnné prostředí."""
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        settings: dict[str, Any] = json.load(f)

    env_voice = os.getenv("TTS_VOICE", "").strip()
    if env_voice in VOICE_OPTIONS:
        settings["voice"] = env_voice

    env_length = os.getenv("BRIEFING_LENGTH", "").strip()
    if env_length in LENGTH_PROFILES:
        settings["briefing_length"] = env_length

    env_ntfy = os.getenv("NTFY_TOPIC", "").strip()
    if env_ntfy:
        settings["ntfy_topic"] = env_ntfy

    return settings
