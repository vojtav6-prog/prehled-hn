"""Generování hloubkového analytického ranního briefingu přes Gemini API (Free Tier).

Respektuje procentuální priority témat (topic_weights, součet 100 %):
- Téma s 0 % se vůbec nezařazuje do audia ani textu.
- Rozsah slov v každé sekci přímo odpovídá procentuální váze (výchozí největší váha: Nemovitosti a stavba).
"""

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

from config import (
    DEFAULT_TOPIC_WEIGHTS,
    LENGTH_PROFILES,
    PRAGUE_TZ,
    SECTION_META,
    get_ordered_active_sections,
    normalize_topic_weights,
)

logger = logging.getLogger(__name__)

GEMINI_MODELS = [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
]

MARKDOWN_NOISE_RE = re.compile(r"[*_`#•▪◦\[\]]+")
DASH_PAUSE_RE = re.compile(r"\s*[—–]\s*|\s+-\s+")
COLON_RE = re.compile(r"\s*:\s*")
MULTI_DOT_RE = re.compile(r"\.{2,}")
MULTISPACE_RE = re.compile(r"\s+")


class SourceRef(BaseModel):
    title: str = Field(description="Přesný nebo zkrácený titulek původního článku.")
    source: str = Field(description="Název média (např. Hospodářské noviny, ČTK, E15).")
    url: str = Field(description="Přesný odkaz URL převzatý ze vstupního seznamu zpráv.")


class BriefingSection(BaseModel):
    id: str = Field(description="Přesný identifikátor aktivní sekce z vyžádaného seznamu.")
    headline: str = Field(description="Úderný redakční titulek sekce (max 95 znaků).")
    summary_points: list[str] = Field(
        description="2 až 3 stručné klíčové poznatky pro rychlé přečtení (každý max 145 znaků)."
    )
    text_body: str = Field(
        description="Plný hloubkový analytický text (ucelené odstavce: fakta, širší souvislosti a konkrétní dopad do budoucnosti)."
    )
    audio_script: str = Field(
        description="Plynulý souvislý mluvený komentář v JEDNOM bloku textu (bez prázdných řádků, bez odrážek, bez pomlček, bez dvojteček a bez čtení tabulek kurzů)."
    )
    sources: list[SourceRef] = Field(
        description="2 až 4 původní zdrojové články použité v této sekci (pouze platné URL ze vstupu)."
    )


class BriefingOutput(BaseModel):
    edition_headline: str = Field(description="Hlavní redakční titulek dnešního vydání (max 105 znaků).")
    edition_teaser: str = Field(description="Krátké 1–2věté shrnutí dnešních klíčových událostí pro notifikaci.")
    intro_audio: str = Field(
        description="Svižný ranní úvod moderátora v jednom bloku (35–50 slov): pozdrav, datum a uvedení hlavního tématu dne."
    )
    sections: list[BriefingSection] = Field(
        description="Aktivní sekce v přesném požadovaném pořadí a rozsahu podle jejich procentuální priority."
    )
    outro_audio: str = Field(
        description="Krátké plynulé rozloučení moderátora (20–30 slov, bez prázdných řádků a pomlček)."
    )


def sanitize_spoken_text(text: str) -> str:
    """Vyčistí text pro TTS tak, aby v něm nebyly zbytečné pauzy, prázdné řádky, pomlčky ani dvojtečky."""
    cleaned = MARKDOWN_NOISE_RE.sub("", text or "")
    cleaned = cleaned.replace("\r\n", " ").replace("\n", " ")
    cleaned = DASH_PAUSE_RE.sub(", ", cleaned)
    cleaned = COLON_RE.sub(", ", cleaned)
    cleaned = cleaned.replace(";", ",")
    cleaned = MULTI_DOT_RE.sub(".", cleaned)
    cleaned = MULTISPACE_RE.sub(" ", cleaned).strip()
    return cleaned


def _count_spoken_words(parsed: BriefingOutput) -> int:
    parts = [parsed.intro_audio, parsed.outro_audio] + [s.audio_script for s in parsed.sections]
    return sum(len(sanitize_spoken_text(p).split()) for p in parts)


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


def _build_prompt(
    news_bundle: dict[str, Any],
    length_key: str,
    ordered_sections: list[tuple[str, int]],
    now_prague: datetime,
    extra_expansion_note: str = "",
) -> str:
    profile = LENGTH_PROFILES.get(length_key, LENGTH_PROFILES["standard"])
    czech_date = _format_czech_date(now_prague)
    body_word_budget = max(350, profile["target_words"] - 70)

    section_instructions = []
    for rank, (sec_id, weight) in enumerate(ordered_sections, start=1):
        meta = SECTION_META[sec_id]
        sec_words = max(70, round(body_word_budget * (weight / 100.0)))
        low = max(60, int(sec_words * 0.9))
        high = int(sec_words * 1.15)
        extra_hint = ""
        if sec_id == "nemovitosti_stavba" and weight >= 25:
            extra_hint = " (HLAVNÍ TÉMA: rozeber 2 až 3 podrobné souvislosti – ceny bytů, hypotéky, nájmy, development, stavební náklady, územní plánování)"
        section_instructions.append(
            f"   {rank}) `{sec_id}` – {meta['label']} [priorita {weight} %, cílový rozsah audio_script: {low}–{high} slov]: {meta['description']}{extra_hint}"
        )

    sections_block = "\n".join(section_instructions)

    compact_articles = [
        {
            "id": idx,
            "source": item["source"],
            "hint": item["category_hint"],
            "title": item["title"],
            "summary": item["summary"],
            "url": item["link"],
        }
        for idx, item in enumerate(news_bundle["items"], start=1)
    ]
    articles_json = json.dumps(compact_articles, ensure_ascii=False)

    return f"""Jsi elitní český ekonomický a realitní komentátor ranního audio briefingu „Přehled HN“.
Dnes je {czech_date}.

Tvým úkolem je vytvořit hloubkový, svižný a praktický ranní ekonomický briefing ze zpráv za posledních 24 hodin přesně podle procentuálních priorit témat níže.

POVINNÁ DÉLKA MLUVENÉHO SCÉNÁŘE (PRO 5–6 MINUT POSLECHU PŘI SVIŽNÉM TEMPU +8 %):
- Profil: {profile['label']}.
- Celkový rozsah mluveného slova (`intro_audio` + všechna pole `audio_script` + `outro_audio`) MUSÍ dosáhnout minimálně **{profile['min_words']} slov** a ideálně kolem **{profile['target_words']} slov**.
{extra_expansion_note}

POVINNÉ POŘADÍ A PROCENTUÁLNÍ ROZLOŽENÍ AKTIVNÍCH SEKCÍ (celkem 100 %):
{sections_block}

KLÍČOVÁ REDAKČNÍ PRAVIDLA:
1. ŽÁDNÝ holý výčet titulků. U každého důležitého tématu rozeber tři vrstvy:
   - Co se stalo (konkrétní fakta a čísla),
   - Proč je to důležité / širší kontext,
   - Co z toho vyplývá do budoucnosti a s čím počítat (dopad na nemovitosti, hypotéky, peněženku, investice a podnikání).
2. STYL PRO PLYNULÝ POSLECH BEZ DLOUHÝCH PAUZ (`intro_audio`, `audio_script`, `outro_audio`):
   - Piš každé `audio_script` jako **jeden souvislý odstavec** bez prázdných řádků a odřádkování.
   - Nepoužívej pomlčky, dvojtečky, odrážky, závorky, markdown hvězdičky ani recitování tabulek kurzů a akcií.
3. Zdroje (`sources`): Používej VÝHRADNĚ skutečné URL adresy ze vstupního seznamu níže.
4. V `text_body` piš přehledné novinové odstavce oddělené prázdným řádkem (bez markdown hvězdiček).

VSTUPNÍ ZPRÁVY ZA POSLEDNÍCH 24 HODIN:
{articles_json}
"""


def _call_gemini_once(client: genai.Client, prompt: str) -> tuple[BriefingOutput, str]:
    last_error: Exception | None = None
    for model_name in GEMINI_MODELS:
        for attempt in range(2):
            try:
                logger.info("Generuji briefing přes Gemini model '%s' (pokus %d)…", model_name, attempt + 1)
                response = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.5,
                        max_output_tokens=8192,
                        response_mime_type="application/json",
                        response_schema=BriefingOutput,
                    ),
                )
                raw_text = response.text
                if not raw_text:
                    raise RuntimeError("Gemini vrátil prázdnou odpověď.")
                return BriefingOutput.model_validate_json(raw_text), model_name
            except Exception as exc:
                last_error = exc
                logger.warning("Model '%s' (pokus %d) selhal: %s", model_name, attempt + 1, exc)
                if "429" in str(exc) or "quota" in str(exc).lower() or "resource_exhausted" in str(exc).lower():
                    time.sleep(4)
                    break
                time.sleep(2)
    raise RuntimeError(f"Generování přes Gemini selhalo u všech modelů: {last_error}")


def generate_briefing(
    news_bundle: dict[str, Any],
    length_key: str = "standard",
    topic_weights: dict[str, int] | None = None,
) -> dict[str, Any]:
    """Vygeneruje strukturovaný hloubkový briefing podle procentuálních priorit témat."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Chybí proměnná prostředí GEMINI_API_KEY.")

    weights = normalize_topic_weights(topic_weights or DEFAULT_TOPIC_WEIGHTS)
    ordered_active = get_ordered_active_sections(weights)
    profile = LENGTH_PROFILES.get(length_key, LENGTH_PROFILES["standard"])
    now_prague = datetime.now(PRAGUE_TZ)
    valid_urls = {item["link"]: item for item in news_bundle["items"]}
    client = genai.Client(api_key=api_key)

    prompt = _build_prompt(news_bundle, length_key=length_key, ordered_sections=ordered_active, now_prague=now_prague)
    parsed, used_model = _call_gemini_once(client, prompt)
    spoken_words = _count_spoken_words(parsed)
    logger.info("První návrh vygenerován: %d mluvených slov (cíl min %d slov).", spoken_words, profile["min_words"])

    if spoken_words < int(profile["min_words"] * 0.84):
        logger.warning(
            "Scénář má jen %d slov (méně než cílových %d) – spouštím rozšíření…",
            spoken_words,
            profile["min_words"],
        )
        expansion_note = (
            f"\nPOZOR: Předchozí pokus byl krátký ({spoken_words} slov). "
            f"Rozšiř prosím jednotlivé sekce podle jejich procentuálních vah tak, aby celkový mluvený scénář "
            f"dosáhl spolehlivě alespoň {profile['target_words']} slov!\n"
        )
        retry_prompt = _build_prompt(
            news_bundle,
            length_key=length_key,
            ordered_sections=ordered_active,
            now_prague=now_prague,
            extra_expansion_note=expansion_note,
        )
        try:
            retry_parsed, retry_model = _call_gemini_once(client, retry_prompt)
            retry_words = _count_spoken_words(retry_parsed)
            logger.info("Rozšířený návrh má %d mluvených slov.", retry_words)
            if retry_words > spoken_words:
                parsed = retry_parsed
                used_model = retry_model
                spoken_words = retry_words
        except Exception as exc:
            logger.warning("Rozšíření scénáře selhalo, ponechávám první návrh: %s", exc)

    section_map = {sec.id: sec for sec in parsed.sections}
    normalized_sections: list[dict[str, Any]] = []

    for sec_id, weight in ordered_active:
        meta = SECTION_META[sec_id]
        sec = section_map.get(sec_id)
        if sec is None:
            normalized_sections.append(
                {
                    "id": sec_id,
                    "weight": weight,
                    "label": meta["label"],
                    "description": meta["description"],
                    "headline": f"{meta['label']} – klidnější den",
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
                "weight": weight,
                "label": meta["label"],
                "description": meta["description"],
                "headline": sec.headline.strip(),
                "summary_points": [pt.strip() for pt in sec.summary_points if pt.strip()][:4],
                "text_body": sec.text_body.strip(),
                "audio_script": sanitize_spoken_text(sec.audio_script),
                "sources": verified_sources,
            }
        )

    return {
        "model": used_model,
        "length_profile": length_key,
        "topic_weights": weights,
        "spoken_word_count": spoken_words,
        "edition_headline": parsed.edition_headline.strip(),
        "edition_teaser": parsed.edition_teaser.strip(),
        "intro_audio": sanitize_spoken_text(parsed.intro_audio),
        "outro_audio": sanitize_spoken_text(parsed.outro_audio),
        "sections": normalized_sections,
    }
