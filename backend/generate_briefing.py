"""Generování hloubkového analytického ranního briefingu + denní 1leté investiční příležitosti přes Gemini API.

Respektuje procentuální priority témat (topic_weights, součet 100 %), používá rychlé dostupné textové
modely řady Gemini 3.x s tvrdým timeoutem (75 s), vypnutým AFC a minimálním thinking režimem.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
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
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.6-flash",
    "gemini-3.7-flash",
    "gemini-3.8-flash",
    "gemini-3.1-flash-lite",
]

# HttpOptions.timeout v google-genai SDK je v MILISEKUNDÁCH (75_000 ms = 75 s)
GEMINI_TIMEOUT_SEC = 75
GEMINI_HTTP_TIMEOUT_MS = GEMINI_TIMEOUT_SEC * 1000

EXCLUDED_MODEL_SUBSTRINGS = (
    "image",
    "imagen",
    "veo",
    "tts",
    "audio",
    "live",
    "omni",
    "embedding",
    "robotics",
    "aqa",
    "bison",
    "computer-use",
    "deep-research",
    "learnlm",
    "gemma",
)

MAX_PROMPT_ARTICLES = 36
MAX_ARTICLE_SUMMARY_CHARS = 180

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


class InvestmentOpportunity(BaseModel):
    name: str = Field(description="Název konkrétní investiční příležitosti (akcie, ETF, sektor či aktivum).")
    ticker: str = Field(description="Burzovní ticker nebo zkratka (např. ASML, CEZ.PR, VWCE, Zlato), případně prázdný řetězec.")
    asset_type: str = Field(description="Typ aktiva (např. Akcie, ETF, Sektor, Dluhopisy, Komodita).")
    horizon: str = Field(default="1 rok", description="Investiční horizont – vždy '1 rok'.")
    summary: str = Field(
        description="Jeden stručný a čtivý úvodní odstavec na hlavní kartu (2–3 věty, cca 220–320 znaků), bez markdownu."
    )
    thesis: str = Field(
        description="Podrobný kontext a investiční teze na horizont cca 1 roku (proč dává smysl právě v dnešním makro/tržním prostředí)."
    )
    pros: list[str] = Field(
        description="3 až 4 konkrétní výhody a důvody PRO (fundamenty, ocenění, katalyzátory růstu v příštích 12 měsících)."
    )
    cons: list[str] = Field(
        description="3 až 4 poctivé nevýhody a rizika PROTI (co se může pokazit, rizika ocenění, makro nebo regulace)."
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
    investment_opportunity: InvestmentOpportunity | None = Field(
        default=None,
        description="1 konkrétní promyšlená investiční příležitost na horizont 1 roku v aktuálním kontextu.",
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


def _compact_market_context(markets: dict[str, Any] | None) -> str:
    """Vytvoří stručný textový souhrn aktuálních cen a % změn (bez 30–90denních historických polí pro grafy)."""
    if not markets:
        return "(tržní data nejsou k dispozici)"
    lines: list[str] = []
    for item in markets.get("items", []):
        price = item.get("price")
        if price is None:
            continue
        name = item.get("name") or item.get("symbol") or ""
        symbol = item.get("symbol") or ""
        cur = item.get("currency") or ""
        day = item.get("change_pct")
        week = item.get("week_change_pct")
        day_s = f"{day:+.2f}%" if isinstance(day, (int, float)) else "n/a"
        week_s = f", 7D {week:+.2f}%" if isinstance(week, (int, float)) else ""
        lines.append(f"- {name} ({symbol}): {price} {cur} (1D {day_s}{week_s})")
    return "\n".join(lines) if lines else "(tržní data nejsou k dispozici)"


def _build_prompt(
    news_bundle: dict[str, Any],
    length_key: str,
    ordered_sections: list[tuple[str, int]],
    now_prague: datetime,
    markets: dict[str, Any] | None = None,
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

    article_lines: list[str] = []
    for idx, item in enumerate(news_bundle["items"][:MAX_PROMPT_ARTICLES], start=1):
        summary = MULTISPACE_RE.sub(" ", str(item.get("summary") or "")).strip()
        if len(summary) > MAX_ARTICLE_SUMMARY_CHARS:
            summary = summary[: MAX_ARTICLE_SUMMARY_CHARS - 1].rstrip() + "…"
        title = MULTISPACE_RE.sub(" ", str(item.get("title") or "")).strip()
        src = item.get("source") or ""
        hint = item.get("category_hint") or ""
        url = item.get("link") or ""
        article_lines.append(f"[{idx}] {src} ({hint}) | {title} — {summary} | {url}")

    articles_block = "\n".join(article_lines)
    markets_block = _compact_market_context(markets)

    return f"""Jsi elitní český ekonomický, realitní a investiční analytik ranního briefingu „Přehled HN“.
Dnes je {czech_date}.

Tvým úkolem je vytvořit:
A) Hloubkový, svižný a praktický ranní ekonomický briefing ze zpráv za posledních 24 hodin přesně podle procentuálních priorit témat níže.
B) Jednu konkrétní denní „Investiční příležitost (horizont 1 rok)“ v poli `investment_opportunity`.

POVINNÁ DÉLKA MLUVENÉHO SCÉNÁŘE (PRO 5–6 MINUT POSLECHU PŘI SVIŽNÉM TEMPU +8 %):
- Profil: {profile['label']}.
- Celkový rozsah mluveného slova (`intro_audio` + všechna pole `audio_script` + `outro_audio`) MUSÍ dosáhnout minimálně **{profile['min_words']} slov** a ideálně kolem **{profile['target_words']} slov**.
{extra_expansion_note}

POVINNÉ POŘADÍ A PROCENTUÁLNÍ ROZLOŽENÍ AKTIVNÍCH SEKCÍ (celkem 100 %):
{sections_block}

KLÍČOVÁ REDAKČNÍ PRAVIDLA PRO BRIEFING:
1. ŽÁDNÝ holý výčet titulků. U každého důležitého tématu rozeber tři vrstvy:
   - Co se stalo (konkrétní fakta a čísla),
   - Proč je to důležité / širší kontext,
   - Co z toho vyplývá do budoucnosti a s čím počítat (dopad na nemovitosti, hypotéky, peněženku, investice a podnikání).
2. STYL PRO PLYNULÝ POSLECH BEZ DLOUHÝCH PAUZ (`intro_audio`, `audio_script`, `outro_audio`):
   - Piš každé `audio_script` jako **jeden souvislý odstavec** bez prázdných řádků a odřádkování.
   - Nepoužívej pomlčky, dvojtečky, odrážky, závorky, markdown hvězdičky ani recitování tabulek kurzů a akcií.
3. Zdroje (`sources`): Používej VÝHRADNĚ skutečné URL adresy ze vstupního seznamu níže.
4. V `text_body` piš přehledné novinové odstavce oddělené prázdným řádkem (bez markdown hvězdiček).

PRAVIDLA PRO `investment_opportunity` (HORIZONT 1 ROK):
- Vyber **1 konkrétní, reálnou investiční příležitost s horizontem cca 1 roku** (podhodnocená veřejně obchodovaná akcie, ETF, sektor nebo aktivum), která dává smysl v dnešním makroekonomickém a tržním kontextu.
- `summary`: jeden jasný, čtivý odstavec pro náhledovou kartu (2–3 věty, bez markdownu).
- `thesis`: detailní kontext a investiční teze na 12 měsíců.
- `pros`: 3–4 konkrétní argumenty PRO (fundamenty, ocenění, katalyzátory).
- `cons`: 3–4 poctivá rizika PROTI (co může tezi narušit).
- Tuto investiční příležitost NEVKLÁDEJ do `audio_script` – zobrazuje se vizuálně v samostatné kartě.

AKTUÁLNÍ TRŽNÍ KONTEXT (pouze pro orientaci a investiční příležitost, NEČÍST jako tabulku v audiu):
{markets_block}

VSTUPNÍ ZPRÁVY ZA POSLEDNÍCH 24 HODIN:
{articles_block}
"""


def _is_not_found_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "404" in msg or "not_found" in msg or "not found" in msg


def _is_quota_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "429" in msg or "quota" in msg or "resource_exhausted" in msg


def _is_zero_limit_quota_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return _is_quota_error(exc) and ("limit: 0" in msg or "limit:0" in msg)


def _is_timeout_error(exc: Exception) -> bool:
    if isinstance(exc, (TimeoutError, FuturesTimeoutError)):
        return True
    msg = str(exc).lower()
    return "timeout" in msg or "timed out" in msg or "deadline_exceeded" in msg or "deadline exceeded" in msg


def _is_thinking_config_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return ("400" in msg or "invalid_argument" in msg or "invalid argument" in msg) and "thinking" in msg


def _short_error_reason(exc: Exception) -> str:
    text = MULTISPACE_RE.sub(" ", str(exc)).strip()
    if len(text) > 190:
        return text[:189] + "…"
    return text


def _build_generate_config(model_name: str, thinking_mode: str = "minimal") -> types.GenerateContentConfig:
    """Sestaví GenerateContentConfig bez AFC a s omezeným/vypnutým thinking režimem, aby volání nevisela."""
    kwargs: dict[str, Any] = {
        "temperature": 0.5,
        "max_output_tokens": 8192,
        "response_mime_type": "application/json",
        "response_schema": BriefingOutput,
    }

    afc_cls = getattr(types, "AutomaticFunctionCallingConfig", None)
    if afc_cls is not None:
        kwargs["automatic_function_calling"] = afc_cls(disable=True)

    thinking_cls = getattr(types, "ThinkingConfig", None)
    if thinking_cls is not None and thinking_mode != "none":
        low = model_name.lower()
        is_gemini_3_plus = bool(re.search(r"gemini-[3-9]\.", low))
        try:
            if is_gemini_3_plus:
                level_enum = getattr(types, "ThinkingLevel", None)
                level_name = "MINIMAL" if thinking_mode == "minimal" else "LOW"
                level_val = getattr(level_enum, level_name, level_name) if level_enum is not None else level_name
                kwargs["thinking_config"] = thinking_cls(thinking_level=level_val)
            else:
                budget = 0 if thinking_mode == "minimal" else 512
                kwargs["thinking_config"] = thinking_cls(thinking_budget=budget)
        except TypeError:
            try:
                kwargs["thinking_config"] = thinking_cls(thinking_budget=0)
            except TypeError:
                pass

    return types.GenerateContentConfig(**kwargs)


def _generate_content_with_hard_timeout(
    client: genai.Client,
    model_name: str,
    prompt: str,
    config: types.GenerateContentConfig,
    timeout_sec: int | None = None,
) -> Any:
    """Spustí generate_content s tvrdým wall-clock timeoutem, aby se proces nikdy nezasekl."""
    effective_timeout = timeout_sec if timeout_sec is not None else (GEMINI_TIMEOUT_SEC + 5)
    pool = ThreadPoolExecutor(max_workers=1)
    future = pool.submit(
        client.models.generate_content,
        model=model_name,
        contents=prompt,
        config=config,
    )
    try:
        return future.result(timeout=effective_timeout)
    except FuturesTimeoutError as exc:
        future.cancel()
        raise TimeoutError(f"Model '{model_name}' neodpověděl do {effective_timeout} s.") from exc
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


def create_gemini_client(api_key: str, timeout_ms: int = GEMINI_HTTP_TIMEOUT_MS) -> genai.Client:
    """Vytvoří genai.Client s explicitním HTTP timeoutem v milisekundách."""
    http_opts_cls = getattr(types, "HttpOptions", None)
    if http_opts_cls is not None:
        try:
            return genai.Client(api_key=api_key, http_options=http_opts_cls(timeout=timeout_ms))
        except TypeError:
            pass
    return genai.Client(api_key=api_key)


def discover_fallback_models(client: genai.Client, exclude: set[str] | None = None) -> list[str]:
    """Dynamicky najde dostupné čistě textové flash modely podporující generateContent přes client.models.list()."""
    excluded = {name.removeprefix("models/").lower() for name in (exclude or set())}
    candidates: list[str] = []

    try:
        for model in client.models.list():
            raw_name = getattr(model, "name", "") or ""
            short_name = raw_name.removeprefix("models/").strip()
            lower = short_name.lower()
            if not short_name or lower in excluded:
                continue
            if "gemini" not in lower or "flash" not in lower:
                continue
            if any(bad in lower for bad in EXCLUDED_MODEL_SUBSTRINGS):
                continue

            actions = (
                getattr(model, "supported_actions", None)
                or getattr(model, "supported_generation_methods", None)
                or []
            )
            supports_generate = any("generatecontent" in str(a).lower() for a in actions)
            if not supports_generate:
                continue
            candidates.append(short_name)
    except Exception as exc:
        logger.warning("Automatické zjištění dostupných Gemini modelů (models.list) selhalo: %s", exc)
        return []

    def _sort_key(name: str) -> tuple[int, int, tuple[int, ...], str]:
        low = name.lower()
        is_preview = 1 if ("preview" in low or "exp" in low) else 0
        is_lite = 1 if "lite" in low else 0
        nums = tuple(-int(n) for n in re.findall(r"\d+", low)[:3]) or (0,)
        return (is_preview, is_lite, nums, low)

    candidates.sort(key=_sort_key)
    logger.info("Automatický fallback přes models.list() našel %d textových flash modelů: %s", len(candidates), candidates[:8])
    return candidates


def _try_model_list(
    client: genai.Client,
    prompt: str,
    models: list[str],
    errors_log: list[str],
) -> tuple[BriefingOutput | None, str | None, bool]:
    saw_not_found = False

    for model_name in models:
        thinking_modes = ["minimal", "low", "none"]
        mode_idx = 0
        attempt = 0

        while attempt < 2 and mode_idx < len(thinking_modes):
            thinking_mode = thinking_modes[mode_idx]
            attempt += 1
            t0 = time.monotonic()
            try:
                logger.info(
                    "Generuji briefing přes Gemini model '%s' (pokus %d, thinking=%s, timeout=%ds)…",
                    model_name,
                    attempt,
                    thinking_mode,
                    GEMINI_TIMEOUT_SEC,
                )
                cfg = _build_generate_config(model_name, thinking_mode=thinking_mode)
                response = _generate_content_with_hard_timeout(client, model_name, prompt, cfg)
                raw_text = response.text
                if not raw_text:
                    raise RuntimeError("Gemini vrátil prázdnou odpověď.")
                parsed = BriefingOutput.model_validate_json(raw_text)
                logger.info("Model '%s' úspěšně odpověděl za %.1f s.", model_name, time.monotonic() - t0)
                return parsed, model_name, saw_not_found
            except Exception as exc:
                elapsed = time.monotonic() - t0
                reason = _short_error_reason(exc)
                logger.warning("Model '%s' (pokus %d, %.1f s) selhal: %s", model_name, attempt, elapsed, reason)

                if _is_thinking_config_error(exc) and mode_idx + 1 < len(thinking_modes):
                    mode_idx += 1
                    attempt = 0
                    logger.info("Model '%s' nepodporuje thinking=%s – zkouším thinking=%s…", model_name, thinking_mode, thinking_modes[mode_idx])
                    continue
                if _is_not_found_error(exc):
                    saw_not_found = True
                    errors_log.append(f"{model_name}: 404 NOT_FOUND ({reason})")
                    break
                if _is_zero_limit_quota_error(exc):
                    errors_log.append(f"{model_name}: 429 limit:0 nedostupný na Free Tieru ({reason})")
                    break
                if _is_timeout_error(exc):
                    errors_log.append(f"{model_name}: timeout po {elapsed:.0f} s ({reason})")
                    break
                if _is_quota_error(exc):
                    errors_log.append(f"{model_name}: 429 limit požadavků/tokenů ({reason})")
                    time.sleep(3)
                    break
                if attempt >= 2:
                    errors_log.append(f"{model_name}: {reason}")
                else:
                    time.sleep(2)

    return None, None, saw_not_found


def _call_gemini_once(client: genai.Client, prompt: str) -> tuple[BriefingOutput, str]:
    est_tokens = max(1, len(prompt) // 4)
    logger.info("Velikost Gemini promptu: %d znaků (odhad ~%d vstupních tokenů).", len(prompt), est_tokens)

    errors_log: list[str] = []
    parsed, used_model, saw_not_found = _try_model_list(client, prompt, GEMINI_MODELS, errors_log)
    if parsed is not None and used_model is not None:
        return parsed, used_model

    logger.warning(
        "Primární textové Gemini modely selhaly (%d pokusů, saw_not_found=%s) – zkouším dynamický fallback přes models.list()…",
        len(errors_log),
        saw_not_found,
    )
    discovered = discover_fallback_models(client, exclude=set(GEMINI_MODELS))
    if discovered:
        parsed_fb, used_fb, _ = _try_model_list(client, prompt, discovered[:8], errors_log)
        if parsed_fb is not None and used_fb is not None:
            return parsed_fb, used_fb

    summary = " | ".join(errors_log) if errors_log else "Neznámá chyba bez detailu"
    logger.error("Přehled selhání všech zkoušených Gemini modelů:\n  - %s", "\n  - ".join(errors_log))
    raise RuntimeError(f"Generování přes Gemini selhalo u všech modelů: {summary}")


def generate_briefing(
    news_bundle: dict[str, Any],
    length_key: str = "standard",
    topic_weights: dict[str, int] | None = None,
    markets: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Vygeneruje strukturovaný hloubkový briefing + denní 1letou investiční příležitost."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Chybí proměnná prostředí GEMINI_API_KEY.")

    weights = normalize_topic_weights(topic_weights or DEFAULT_TOPIC_WEIGHTS)
    ordered_active = get_ordered_active_sections(weights)
    profile = LENGTH_PROFILES.get(length_key, LENGTH_PROFILES["standard"])
    now_prague = datetime.now(PRAGUE_TZ)
    valid_urls = {item["link"]: item for item in news_bundle["items"]}
    client = create_gemini_client(api_key, timeout_ms=GEMINI_HTTP_TIMEOUT_MS)

    prompt = _build_prompt(
        news_bundle,
        length_key=length_key,
        ordered_sections=ordered_active,
        now_prague=now_prague,
        markets=markets,
    )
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
            markets=markets,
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

    investment_opp: dict[str, Any] | None = None
    try:
        opp = parsed.investment_opportunity
        if opp and opp.name.strip() and opp.summary.strip():
            investment_opp = {
                "name": opp.name.strip(),
                "ticker": (opp.ticker or "").strip(),
                "asset_type": (opp.asset_type or "").strip() or "Akcie",
                "horizon": "1 rok",
                "summary": opp.summary.strip(),
                "thesis": (opp.thesis or opp.summary).strip(),
                "pros": [p.strip() for p in (opp.pros or []) if p and p.strip()][:5],
                "cons": [c.strip() for c in (opp.cons or []) if c and c.strip()][:5],
            }
    except Exception as exc:
        logger.warning("Zpracování investment_opportunity selhalo – pokračuji bez této sekce: %s", exc)
        investment_opp = None

    return {
        "model": used_model,
        "length_profile": length_key,
        "topic_weights": weights,
        "spoken_word_count": spoken_words,
        "edition_headline": parsed.edition_headline.strip(),
        "edition_teaser": parsed.edition_teaser.strip(),
        "intro_audio": sanitize_spoken_text(parsed.intro_audio),
        "outro_audio": sanitize_spoken_text(parsed.outro_audio),
        "investment_opportunity": investment_opp,
        "sections": normalized_sections,
    }
