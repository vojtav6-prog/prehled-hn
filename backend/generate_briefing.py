"""Generování hloubkového analytického ranního briefingu přes Gemini API (Free Tier)."""

from __future__ import annotations

import json
import logging
import os
import re
import time
from datetime import datetime
from typing import Any

from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from config import LENGTH_PROFILES, PRAGUE_TZ, SECTION_META, SECTION_ORDER

logger = logging.getLogger(__name__)

GEMINI_MODELS = [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
]

MARKDOWN_NOISE_RE = re.compile(r"[*_`#•▪◦]+")
MULTISPACE_RE = re.compile(r"\s+")


class SourceRef(BaseModel):
    title: str = Field(description="Přesný nebo zkrácený titulek původního článku.")
    source: str = Field(description="Název média (např. Hospodářské noviny, ČTK, E15).")
    url: str = Field(description="Přesný odkaz URL převzatý ze vstupního seznamu zpráv.")


class BriefingSection(BaseModel):
    id: str = Field(
        description="Přesný identifikátor sekce: makro_politika | byznys_firmy | nemovitosti_stavba | investice_trhy | tech_ai"
    )
    headline: str = Field(description="Úderný analytický titulek celé sekce (max 90 znaků).")
    summary_points: list[str] = Field(
        description="2 až 3 stručné klíčové poznatky pro rychlé vizuální přečtení (každý max 140 znaků)."
    )
    text_body: str = Field(
        description="Plný analytický text pro čtení v aplikaci (2–3 plynulé odstavce: co se stalo, kontext, co z toho vyplývá do budoucnosti)."
    )
    audio_script: str = Field(
        description="Plynulý mluvený komentář pro TTS čtení bez odrážek, bez markdownu, bez symbolů a bez recitování tabulek kurzů."
    )
    sources: list[SourceRef] = Field(
        description="2 až 4 původní zdrojové články použité v této sekci (pouze platné URL ze vstupu)."
    )


class BriefingOutput(BaseModel):
    edition_headline: str = Field(description="Hlavní titulek dnešního ranního vydání (max 100 znaků).")
    edition_teaser: str = Field(description="Krátký 1–2větý souhrn pro push notifikaci a kartu vydání.")
    intro_audio: str = Field(
        description="Přirozený ranní pozdrav moderátora s datem a 1–2větým uvedením hlavního tématu dne (bez markdownu)."
    )
    sections: list[BriefingSection] = Field(
        description="Přesně 5 sekcí v pořadí: makro_politika, byznys_firmy, nemovitosti_stavba, investice_trhy, tech_ai."
    )
    outro_audio: str = Field(
        description="Krátké lidské rozloučení moderátora na konec ranního přehledu (1–2 věty, bez markdownu)."
    )


def _sanitize_spoken_text(text: str) -> str:
    """Odstraní případné markdown znaky a nadbytečné mezery pro čistý výstup TTS."""
    cleaned = MARKDOWN_NOISE_RE.sub("", text or "")
    cleaned = cleaned.replace("—", ", ").replace("–", ", ")
    cleaned = MULTISPACE_RE.sub(" ", cleaned).strip()
    return cleaned


def _format_czech_date(dt: datetime) -> str:
    days = ["pondělí", "úterý", "středa", "čtvrtek", "pátek", "sobota", "neděle"]
    months = [
        "",
        "ledna",
        "února",
        "března",
        "dubna",
        "května",
        "června",
        "července",
        "srpna",
        "září",
        "října",
        "listopadu",
        "prosince",
    ]
    return f"{days[dt.weekday()]} {dt.day}. {months[dt.month]} {dt.year}"


def _build_prompt(news_bundle: dict[str, Any], length_key: str, now_prague: datetime) -> str:
    profile = LENGTH_PROFILES.get(length_key, LENGTH_PROFILES["standard"])
    czech_date = _format_czech_date(now_prague)

    compact_articles = []
    for idx, item in enumerate(news_bundle["items"], start=1):
        entry = {
            "id": idx,
            "source": item["source"],
            "hint": item["category_hint"],
            "title": item["title"],
            "summary": item["summary"],
            "url": item["link"],
        }
        compact_articles.append(entry)

    articles_json = json.dumps(compact_articles, ensure_ascii=False)

    return f"""Jsi elitní český ekonomický redaktor a moderátor ranního audio briefingu „Přehled HN“.
Dnes je {czech_date}.

Tvým úkolem je vytvořit hloubkový, srozumitelný a praktický ranní ekonomický a byznysový briefing z níže uvedených čerstvých zpráv za posledních 24 hodin.

CÍLOVÁ DÉLKA:
- Profil: {profile['label']} (celkem zhruba {profile['target_words']} slov mluveného slova, tj. {profile['words_per_section']}).

KLÍČOVÁ REDAKČNÍ PRAVIDLA:
1. ŽÁDNÝ holý výčet titulků. U každého důležitého tématu musí jasně a přirozeně zaznít:
   - Co se stalo (stručná a přesná fakta),
   - Proč je to důležité / širší ekonomický kontext,
   - Co z toho vyplývá do budoucnosti a s čím počítat (konkrétní dopad na peněženku, hypotéky, ceny nemovitostí, investice, podnikání nebo práci).
2. Styl pro `intro_audio`, `audio_script` a `outro_audio`:
   - Přirozená, plynulá mluvená čeština jako kvalitní ranní podcast nebo rozhlasový komentář k snídani či do MHD.
   - ZAKÁZÁNO: jakékoliv odrážky, hvězdičky, markdown, závorky s URL nebo suché recitování kurzovního lístku a tabulek akciových cen.
   - V sekci `investice_trhy` komentuj trendy, náladu investorů, výnosy dluhopisů a strategické dopady, NIKOLIV mechanické čtení seznamu kurzů měn a tickerů (ty má uživatel zvlášť v tabulce na obrazovce).
3. Struktura 5 povinných sekcí (použij přesné `id` v tomto pořadí):
   - `makro_politika` – Makroekonomie, ČNB, úrokové sazby, inflace, daně, státní rozpočet, EU.
   - `byznys_firmy` – Hlavní zprávy z českého a světového byznysu, klíčové firmy, energetika, průmysl.
   - `nemovitosti_stavba` – Reality, ceny bytů, hypotéky, nájmy, stavebnictví, development.
   - `investice_trhy` – Trendy na finančních trzích, akcie, dluhopisy, komodity, strategické dopady pro investory.
   - `tech_ai` – Technologie a AI s praktickým dopadem na práci, produktivitu a byznys.
   (Pokud v některé kategorii bylo za 24h méně zpráv, využij nejbližší relevantní ekonomické či technologické souvislosti ze vstupního seznamu a nikdy nenechávej sekci prázdnou.)
4. Zdroje (`sources`): Používej VÝHRADNĚ skutečné URL adresy ze vstupního JSON níže. Nikdy nevymýšlej URL.
5. V `text_body` piš čtivé analytické odstavce oddělené prázdným řádkem (bez markdown hvězdiček).

VSTUPNÍ ZPRÁVY ZA POSLEDNÍCH 24 HODIN:
{articles_json}
"""


def generate_briefing(
    news_bundle: dict[str, Any],
    length_key: str = "standard",
) -> dict[str, Any]:
    """Vygeneruje strukturovaný briefing pomocí Gemini API Free Tier."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Chybí proměnná prostředí GEMINI_API_KEY.")

    now_prague = datetime.now(PRAGUE_TZ)
    prompt = _build_prompt(news_bundle, length_key=length_key, now_prague=now_prague)
    valid_urls = {item["link"]: item for item in news_bundle["items"]}

    client = genai.Client(api_key=api_key)
    last_error: Exception | None = None
    parsed: BriefingOutput | None = None
    used_model = ""

    for model_name in GEMINI_MODELS:
        for attempt in range(2):
            try:
                logger.info("Generuji briefing přes Gemini model '%s' (pokus %d)…", model_name, attempt + 1)
                response = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.45,
                        response_mime_type="application/json",
                        response_schema=BriefingOutput,
                    ),
                )
                raw_text = response.text
                if not raw_text:
                    raise RuntimeError("Gemini vrátil prázdnou odpověď.")
                parsed = BriefingOutput.model_validate_json(raw_text)
                used_model = model_name
                break
            except Exception as exc:
                last_error = exc
                logger.warning("Model '%s' (pokus %d) selhal: %s", model_name, attempt + 1, exc)
                if "429" in str(exc) or "quota" in str(exc).lower() or "resource_exhausted" in str(exc).lower():
                    time.sleep(4)
                    break  # Zkusíme hned další model v řetězci
                time.sleep(2)
        if parsed is not None:
            break

    if parsed is None:
        raise RuntimeError(f"Generování přes Gemini selhalo u všech modelů: {last_error}")

    # Seřadíme a validujeme všech 5 sekcí a ověříme zdrojové URL
    section_map = {sec.id: sec for sec in parsed.sections}
    normalized_sections: list[dict[str, Any]] = []

    for sec_id in SECTION_ORDER:
        meta = SECTION_META[sec_id]
        sec = section_map.get(sec_id)
        if sec is None:
            normalized_sections.append(
                {
                    "id": sec_id,
                    "label": meta["label"],
                    "description": meta["description"],
                    "headline": f"{meta['label']} – bez zásadních mimořádných zpráv",
                    "summary_points": ["Za posledních 24 hodin nepřišla v této kategorii žádná mimořádná událost."],
                    "text_body": "Za posledních 24 hodin se v této oblasti neobjevila zásadní mimořádná událost.",
                    "audio_script": "",
                    "sources": [],
                }
            )
            continue

        verified_sources: list[dict[str, str]] = []
        seen_urls: set[str] = set()
        for src in sec.sources:
            if src.url in valid_urls and src.url not in seen_urls:
                seen_urls.add(src.url)
                verified_sources.append(
                    {
                        "title": src.title.strip() or valid_urls[src.url]["title"],
                        "source": src.source.strip() or valid_urls[src.url]["source"],
                        "url": src.url,
                    }
                )

        normalized_sections.append(
            {
                "id": sec_id,
                "label": meta["label"],
                "description": meta["description"],
                "headline": sec.headline.strip(),
                "summary_points": [pt.strip() for pt in sec.summary_points if pt.strip()][:4],
                "text_body": sec.text_body.strip(),
                "audio_script": _sanitize_spoken_text(sec.audio_script),
                "sources": verified_sources,
            }
        )

    return {
        "model": used_model,
        "length_profile": length_key,
        "edition_headline": parsed.edition_headline.strip(),
        "edition_teaser": parsed.edition_teaser.strip(),
        "intro_audio": _sanitize_spoken_text(parsed.intro_audio),
        "outro_audio": _sanitize_spoken_text(parsed.outro_audio),
        "sections": normalized_sections,
    }
