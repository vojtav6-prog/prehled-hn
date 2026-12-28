"""Generování hloubkového analytického ranního briefingu přes Gemini API (Free Tier).

Zajišťuje plnohodnotný 5–6minutový mluvený komentář (750–900+ slov ve standardním režimu)
s jasnou analytickou strukturou: co se stalo -> kontext -> co z toho vyplývá do budoucnosti.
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
    headline: str = Field(description="Úderný redakční titulek sekce (max 95 znaků).")
    summary_points: list[str] = Field(
        description="2 až 3 stručné klíčové poznatky pro rychlé přečtení (každý max 145 znaků)."
    )
    text_body: str = Field(
        description="Plný hloubkový analytický text (3 ucelené odstavce: fakta, širší souvislosti a konkrétní dopad do budoucnosti)."
    )
    audio_script: str = Field(
        description="Rozsáhlý, plynulý mluvený komentář pro TTS (v režimu standard povinně 155–190 slov na sekci!), bez odrážek, bez markdownu a bez čtení kurzovních tabulek."
    )
    sources: list[SourceRef] = Field(
        description="2 až 4 původní zdrojové články použité v této sekci (pouze platné URL ze vstupu)."
    )


class BriefingOutput(BaseModel):
    edition_headline: str = Field(description="Hlavní redakční titulek dnešního vydání (max 105 znaků).")
    edition_teaser: str = Field(description="Krátké 1–2věté shrnutí dnešních klíčových událostí pro notifikaci.")
    intro_audio: str = Field(
        description="Přirozený ranní úvod moderátora (cca 45–60 slov): pozdrav, datum a přehled 2–3 nejzásadnějších témat, která dnes posluchač uslyší."
    )
    sections: list[BriefingSection] = Field(
        description="Přesně 5 hloubkových sekcí v pořadí: makro_politika, byznys_firmy, nemovitosti_stavba, investice_trhy, tech_ai."
    )
    outro_audio: str = Field(
        description="Krátké přirozené rozloučení moderátora (cca 25–35 slov, bez markdownu)."
    )


def _sanitize_spoken_text(text: str) -> str:
    """Odstraní případné markdown znaky a nadbytečné mezery pro čistý výstup TTS."""
    cleaned = MARKDOWN_NOISE_RE.sub("", text or "")
    cleaned = cleaned.replace("—", ", ").replace("–", ", ")
    cleaned = MULTISPACE_RE.sub(" ", cleaned).strip()
    return cleaned


def _count_spoken_words(parsed: BriefingOutput) -> int:
    parts = [parsed.intro_audio, parsed.outro_audio] + [s.audio_script for s in parsed.sections]
    return sum(len(_sanitize_spoken_text(p).split()) for p in parts)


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
    now_prague: datetime,
    extra_expansion_note: str = "",
) -> str:
    profile = LENGTH_PROFILES.get(length_key, LENGTH_PROFILES["standard"])
    czech_date = _format_czech_date(now_prague)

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

    return f"""Jsi elitní český ekonomický komentátor a moderátor ranního audio briefingu „Přehled HN“.
Dnes je {czech_date}.

Tvým úkolem je vytvořit plnohodnotný, hloubkový a praktický ranní ekonomický a byznysový briefing ze zpráv za posledních 24 hodin. Posluchač si tento briefing pouští ráno u snídaně nebo cestou v MHD a očekává kvalitní 5 až 6 minut dlouhý poslech plný souvislostí – NIKOLIV krátký jednominutový výtah!

POVÍNNÁ DÉLKA MLUVENÉHO SCÉNÁŘE (VELMI DŮLEŽITÉ):
- Zvolený profil: {profile['label']}.
- Celkový rozsah mluveného slova (`intro_audio` + všech 5 polí `audio_script` + `outro_audio`) MUSÍ dosáhnout minimálně **{profile['min_words']} slov** a ideálně kolem **{profile['target_words']} slov** (~{profile['est_minutes']} minut čtení nahlas).
- Každé jedno pole `audio_script` musí mít **{profile['words_per_section']}**! Nerozepisuj se jen v jedné větě – u vybraných hlavních zpráv v každé sekci jdi opravdu do hloubky a rozeber všechny souvislosti.
{extra_expansion_note}

KLÍČOVÁ REDAKČNÍ PRAVIDLA:
1. ŽÁDNÝ povrchní výčet titulků. Vyber v každé sekci 1 až 2 nejdůležitější události dne a u každé se pořádně rozpovídej ve třech vrstvách:
   - **Co se stalo**: přesná, srozumitelná fakta a klíčová čísla.
   - **Proč je to důležité / širší kontext**: jak to zapadá do vývoje české i evropské ekonomiky, regulace, chování firem nebo centrálních bank.
   - **Co z toho vyplývá do budoucnosti a s čím počítat**: konkrétní praktický dopad pro běžného posluchače, podnikatele a investora (peněženka, ceny energií, hypotéky, nájmy, sazby na spoření, strategie portfolia, trh práce).
2. Styl pro `intro_audio`, `audio_script` a `outro_audio`:
   - Přirozená, poutavá, plynulá mluvená čeština jako ranní komentář v kvalitním ekonomickém podcastu. Používej přirozené slovní přechody mezi myšlenkami.
   - ZAKÁZÁNO: jakékoliv odrážky, hvězdičky, markdown, závorky s URL nebo suché recitování kurzovního lístku a tabulek akciových cen.
   - V sekci `investice_trhy` komentuj trendy, náladu investorů, výnosy dluhopisů a strategické dopady, NIKOLIV mechanické čtení seznamu kurzů měn a tickerů (ty má uživatel zvlášť v přehledové tabulce na obrazovce).
3. Struktura 5 povinných sekcí (použij přesné `id` v tomto pořadí):
   - `makro_politika` – Makroekonomie, ČNB, úrokové sazby, inflace, daně, státní rozpočet, EU.
   - `byznys_firmy` – Hlavní zprávy z českého a světového byznysu, klíčové firmy, energetika, průmysl.
   - `nemovitosti_stavba` – Reality, ceny bytů, hypotéky, nájmy, stavebnictví, development.
   - `investice_trhy` – Trendy na finančních trzích, akcie, dluhopisy, komodity, strategické dopady pro investory.
   - `tech_ai` – Technologie a AI s praktickým dopadem na práci, produktivitu a byznys.
   (Pokud v některé kategorii bylo za posledních 24 hodin méně zpráv, rozveď nejbližší relevantní ekonomické či technologické souvislosti ze vstupních článků a vysvětli jejich delší trend, aby žádná sekce nebyla krátká ani prázdná.)
4. Zdroje (`sources`): Používej VÝHRADNĚ skutečné URL adresy ze vstupního JSON níže. Nikdy nevymýšlej URL.
5. V `text_body` piš plnohodnotné čtivé novinové odstavce oddělené prázdným řádkem (bez markdown hvězdiček).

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
) -> dict[str, Any]:
    """Vygeneruje strukturovaný hloubkový briefing (cca 5–6 min) pomocí Gemini API Free Tier."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Chybí proměnná prostředí GEMINI_API_KEY.")

    profile = LENGTH_PROFILES.get(length_key, LENGTH_PROFILES["standard"])
    now_prague = datetime.now(PRAGUE_TZ)
    valid_urls = {item["link"]: item for item in news_bundle["items"]}
    client = genai.Client(api_key=api_key)

    prompt = _build_prompt(news_bundle, length_key=length_key, now_prague=now_prague)
    parsed, used_model = _call_gemini_once(client, prompt)
    spoken_words = _count_spoken_words(parsed)
    logger.info("První návrh vygenerován: %d mluvených slov (cíl min %d slov).", spoken_words, profile["min_words"])

    # Pokud Gemini vygeneroval příliš stručný scénář, spustíme jedno cílené rozšíření
    if spoken_words < int(profile["min_words"] * 0.82):
        logger.warning(
            "Scénář má jen %d slov (méně než cílových %d) – spouštím rozšíření do plné 5–6min délky…",
            spoken_words,
            profile["min_words"],
        )
        expansion_note = (
            f"\nPOZOR: Předchozí pokus byl příliš krátký ({spoken_words} slov). "
            f"Tentokrát napiš každou z 5 sekcí výrazně podrobněji (skutečně {profile['words_per_section']}), "
            f"rozveď dopady na české domácnosti, firmy, hypotéky a investory tak, aby celkový audio scénář měl spolehlivě "
            f"alespoň {profile['target_words']} slov (~{profile['est_minutes']} minut poslechu)!\n"
        )
        retry_prompt = _build_prompt(
            news_bundle,
            length_key=length_key,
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

    for sec_id in SECTION_ORDER:
        meta = SECTION_META[sec_id]
        sec = section_map.get(sec_id)
        if sec is None:
            normalized_sections.append(
                {
                    "id": sec_id,
                    "label": meta["label"],
                    "description": meta["description"],
                    "headline": f"{meta['label']} – klidnější den na trzích",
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
        "spoken_word_count": spoken_words,
        "edition_headline": parsed.edition_headline.strip(),
        "edition_teaser": parsed.edition_teaser.strip(),
        "intro_audio": _sanitize_spoken_text(parsed.intro_audio),
        "outro_audio": _sanitize_spoken_text(parsed.outro_audio),
        "sections": normalized_sections,
    }
