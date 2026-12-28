"""Konfigurace projektu Přehled HN (pouze hlasy Antonín, procentuální priority témat, 5denní archiv, katalog trhů)."""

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
    "nemovitosti_stavba",
    "makro_politika",
    "byznys_firmy",
    "investice_trhy",
    "tech_ai",
]

DEFAULT_TOPIC_WEIGHTS: dict[str, int] = {
    "nemovitosti_stavba": 35,
    "makro_politika": 20,
    "byznys_firmy": 20,
    "investice_trhy": 15,
    "tech_ai": 10,
}

SECTION_META: dict[str, dict[str, str]] = {
    "nemovitosti_stavba": {
        "label": "Nemovitosti a stavba",
        "short_label": "Nemovitosti",
        "description": "Ceny bytů, hypotéky, nájmy, development, stavební náklady a územní plánování",
    },
    "makro_politika": {
        "label": "Makro a politika",
        "short_label": "Makro",
        "description": "Makroekonomie, ČNB, úrokové sazby, daně, rozpočet, EU",
    },
    "byznys_firmy": {
        "label": "Byznys a firmy",
        "short_label": "Byznys",
        "description": "Hlavní zprávy z českého a světového byznysu a firem",
    },
    "investice_trhy": {
        "label": "Investice a trhy",
        "short_label": "Investice",
        "description": "Trendy na trzích, akcie, dluhopisy, strategické dopady",
    },
    "tech_ai": {
        "label": "Technologie a AI",
        "short_label": "Tech & AI",
        "description": "Technologie a AI s praktickým dopadem na práci a byznys",
    },
}

VOICE_ORDER = [
    "antonin",
    "antonin_hlubsi",
]

VOICE_PRESETS: dict[str, dict[str, str]] = {
    "antonin": {
        "id": "antonin",
        "voice": "cs-CZ-AntoninNeural",
        "rate": "+8%",
        "pitch": "+0Hz",
        "label": "Antonín (mužský, svižný)",
        "short_label": "Antonín svižný",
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
}

LEGACY_VOICE_ALIASES = {
    "cs-CZ-AntoninNeural": "antonin",
    "antonin_standard": "antonin",
    "antonin_fast": "antonin",
    "antonin_news": "antonin_hlubsi",
}

DEFAULT_VOICE_PRESET = "antonin"

# Široký katalog reálně obchodovaných titulů rozdělený do 3 skupin (pro kurzy, grafy 30–90 dní i Výrazné pohyby)
MARKET_GROUPS: list[dict[str, str]] = [
    {"id": "currencies_commodities", "label": "Měny a komodity"},
    {"id": "prague", "label": "Pražská burza (PX)"},
    {"id": "world", "label": "Světová burza"},
]

MARKET_CATALOG: list[dict[str, Any]] = [
    # 1. Měny & komodity
    {"id": "EUR", "symbol": "EURCZK=X", "cnb_code": "EUR", "name": "EUR/CZK", "group": "currencies_commodities", "kind": "fx", "currency": "CZK", "decimals": 2, "default_pinned": True},
    {"id": "USD", "symbol": "USDCZK=X", "cnb_code": "USD", "name": "USD/CZK", "group": "currencies_commodities", "kind": "fx", "currency": "CZK", "decimals": 2, "default_pinned": True},
    {"id": "GBP", "symbol": "GBPCZK=X", "cnb_code": "GBP", "name": "GBP/CZK", "group": "currencies_commodities", "kind": "fx", "currency": "CZK", "decimals": 2, "default_pinned": False},
    {"id": "CHF", "symbol": "CHFCZK=X", "cnb_code": "CHF", "name": "CHF/CZK", "group": "currencies_commodities", "kind": "fx", "currency": "CZK", "decimals": 2, "default_pinned": False},
    {"id": "GOLD", "symbol": "GC=F", "name": "Zlato", "group": "currencies_commodities", "kind": "commodity", "currency": "USD", "decimals": 0, "default_pinned": True},
    {"id": "BTC", "symbol": "BTC-USD", "name": "Bitcoin", "group": "currencies_commodities", "kind": "crypto", "currency": "USD", "decimals": 0, "default_pinned": True},
    # 2. Pražská burza (PX)
    {"id": "PX", "symbol": "PXTR.PR", "fallbacks": ["PXN.PR", "^PX"], "name": "Index PX", "group": "prague", "kind": "index", "currency": "pts", "decimals": 1, "default_pinned": True},
    {"id": "CEZ", "symbol": "CEZ.PR", "name": "ČEZ", "group": "prague", "kind": "stock", "currency": "CZK", "decimals": 1, "default_pinned": True},
    {"id": "KOMB", "symbol": "KOMB.PR", "name": "Komerční banka", "group": "prague", "kind": "stock", "currency": "CZK", "decimals": 1, "default_pinned": True},
    {"id": "ERBAG", "symbol": "ERBAG.PR", "name": "Erste Group", "group": "prague", "kind": "stock", "currency": "CZK", "decimals": 1, "default_pinned": False},
    {"id": "MONET", "symbol": "MONET.PR", "name": "Moneta", "group": "prague", "kind": "stock", "currency": "CZK", "decimals": 1, "default_pinned": True},
    {"id": "COLT", "symbol": "COLT.PR", "fallbacks": ["CZG.PR"], "name": "Colt CZ", "group": "prague", "kind": "stock", "currency": "CZK", "decimals": 1, "default_pinned": False},
    {"id": "KOFOL", "symbol": "KOFOL.PR", "name": "Kofola", "group": "prague", "kind": "stock", "currency": "CZK", "decimals": 1, "default_pinned": False},
    {"id": "TABAK", "symbol": "TABAK.PR", "name": "Philip Morris ČR", "group": "prague", "kind": "stock", "currency": "CZK", "decimals": 0, "default_pinned": False},
    # 3. Světová burza (US / EU / Čína)
    {"id": "SP500", "symbol": "^GSPC", "name": "S&P 500", "group": "world", "kind": "index", "currency": "pts", "decimals": 0, "default_pinned": True},
    {"id": "NVDA", "symbol": "NVDA", "name": "Nvidia", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": True},
    {"id": "TSLA", "symbol": "TSLA", "name": "Tesla", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "AAPL", "symbol": "AAPL", "name": "Apple", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": True},
    {"id": "MSFT", "symbol": "MSFT", "name": "Microsoft", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "AMZN", "symbol": "AMZN", "name": "Amazon", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "GOOGL", "symbol": "GOOGL", "name": "Alphabet", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "META", "symbol": "META", "name": "Meta", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "ASML", "symbol": "ASML", "name": "ASML", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": True},
    {"id": "LVMH", "symbol": "MC.PA", "name": "LVMH", "group": "world", "kind": "stock", "currency": "EUR", "decimals": 1, "default_pinned": False},
    {"id": "NVO", "symbol": "NVO", "name": "Novo Nordisk", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "RHM", "symbol": "RHM.DE", "name": "Rheinmetall", "group": "world", "kind": "stock", "currency": "EUR", "decimals": 1, "default_pinned": False},
    {"id": "TSM", "symbol": "TSM", "name": "TSMC", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "BABA", "symbol": "BABA", "name": "Alibaba", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
    {"id": "BYD", "symbol": "1211.HK", "name": "BYD", "group": "world", "kind": "stock", "currency": "HKD", "decimals": 1, "default_pinned": False},
    {"id": "RKLB", "symbol": "RKLB", "name": "Rocket Lab", "group": "world", "kind": "stock", "currency": "USD", "decimals": 2, "default_pinned": False},
]


def resolve_voice_preset(voice_key: str | None) -> dict[str, str]:
    """Převede ID hlasu na platnou variantu hlasu Antonín."""
    raw = (voice_key or "").strip()
    mapped = LEGACY_VOICE_ALIASES.get(raw, raw)
    return VOICE_PRESETS.get(mapped, VOICE_PRESETS[DEFAULT_VOICE_PRESET])


def normalize_topic_weights(raw_weights: dict[str, Any] | None) -> dict[str, int]:
    """Normalizuje váhy témat tak, aby součet byl přesně 100 % (při zachování 0 % jako vypnuté)."""
    cleaned: dict[str, float] = {}
    for sec_id in SECTION_ORDER:
        val = 0.0
        if isinstance(raw_weights, dict) and sec_id in raw_weights:
            try:
                val = max(0.0, float(raw_weights[sec_id]))
            except (TypeError, ValueError):
                val = 0.0
        else:
            val = float(DEFAULT_TOPIC_WEIGHTS[sec_id])
        cleaned[sec_id] = val

    total = sum(cleaned.values())
    if total <= 0:
        return dict(DEFAULT_TOPIC_WEIGHTS)

    exact = {k: (v / total) * 100.0 for k, v in cleaned.items()}
    floored = {k: int(exact[k]) for k in SECTION_ORDER}
    remainder = 100 - sum(floored.values())

    by_frac = sorted(SECTION_ORDER, key=lambda k: exact[k] - floored[k], reverse=True)
    for k in by_frac[:remainder]:
        floored[k] += 1

    return floored


def get_ordered_active_sections(weights: dict[str, int]) -> list[tuple[str, int]]:
    """Vrátí seznam aktivních sekcí (>0 %) seřazených sestupně podle priority."""
    indexed = [
        (sec_id, int(weights.get(sec_id, 0)), SECTION_ORDER.index(sec_id))
        for sec_id in SECTION_ORDER
        if int(weights.get(sec_id, 0)) > 0
    ]
    indexed.sort(key=lambda item: (-item[1], item[2]))
    return [(sec_id, w) for sec_id, w, _ in indexed]


LENGTH_PROFILES = {
    "short": {
        "label": "Rychlý (~3 min)",
        "target_words": 560,
        "min_words": 470,
        "est_minutes": 3,
    },
    "standard": {
        "label": "Standardní (5–6 min)",
        "target_words": 920,
        "min_words": 780,
        "est_minutes": 6,
    },
    "deep": {
        "label": "Hloubkový (~8–9 min)",
        "target_words": 1350,
        "min_words": 1120,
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
    """Načte config/settings.json, normalizuje váhy na 100 % a doplní env proměnné."""
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        settings: dict[str, Any] = json.load(f)

    preset = resolve_voice_preset(os.getenv("TTS_VOICE", "").strip() or settings.get("voice"))
    settings["voice"] = preset["id"]

    env_length = os.getenv("BRIEFING_LENGTH", "").strip()
    if env_length in LENGTH_PROFILES:
        settings["briefing_length"] = env_length

    settings["retention_days"] = int(settings.get("retention_days", 5))
    settings["topic_weights"] = normalize_topic_weights(settings.get("topic_weights"))

    return settings
