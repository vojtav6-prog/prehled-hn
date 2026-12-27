"""Odolný sběr aktuálních ekonomických a byznysových zpráv z RSS bez škrábání HTML."""

from __future__ import annotations

import html
import logging
import random
import re
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any

import feedparser
import requests

from config import FALLBACK_RSS_SOURCES, PRAGUE_TZ, RSS_SOURCES

logger = logging.getLogger(__name__)

USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36",
]

CLOUDFLARE_SIGNATURES = (
    "just a moment...",
    "cf-browser-verification",
    "attention required! | cloudflare",
    "/cdn-cgi/challenge-platform",
    "verify you are human",
)

TAG_RE = re.compile(r"<[^>]+>")
WHITESPACE_RE = re.compile(r"\s+")
NON_WORD_RE = re.compile(r"[^\w\s]", re.UNICODE)


@dataclass
class NewsItem:
    title: str
    summary: str
    link: str
    source: str
    source_id: str
    category_hint: str
    published_at: str
    priority: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _clean_text(raw: str | None, max_len: int = 420) -> str:
    if not raw:
        return ""
    text = html.unescape(TAG_RE.sub(" ", raw))
    text = WHITESPACE_RE.sub(" ", text).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rsplit(" ", 1)[0] + "…"
    return text


def _is_cloudflare_or_blocked(response: requests.Response) -> bool:
    if response.status_code in (401, 403):
        return True
    sample = (response.text or "")[:3000].lower()
    if any(sig in sample for sig in CLOUDFLARE_SIGNATURES):
        return True
    if response.headers.get("cf-mitigated", "").lower() == "challenge":
        return True
    return False


def _fetch_rss_bytes(url: str, source_name: str, max_retries: int = 3, timeout: int = 15) -> bytes | None:
    """Stáhne RSS obsah s rotací User-Agent, exponenciálním backoffem pro 429/timeout a přeskočením 403/CF."""
    for attempt in range(max_retries):
        headers = {
            "User-Agent": random.choice(USER_AGENTS),
            "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
            "Accept-Language": "cs-CZ,cs;q=0.9,en;q=0.7",
            "Cache-Control": "no-cache",
        }
        try:
            resp = requests.get(url, headers=headers, timeout=timeout)

            if _is_cloudflare_or_blocked(resp):
                logger.warning("Zdroj '%s' vrátil blokaci (%s / Cloudflare) – přeskakuji.", source_name, resp.status_code)
                return None

            if resp.status_code == 429 or resp.status_code >= 500:
                delay = (2 ** attempt) * 1.5 + random.uniform(0.2, 0.9)
                logger.warning(
                    "Zdroj '%s' vrátil HTTP %s (pokus %d/%d), čekám %.1fs…",
                    source_name,
                    resp.status_code,
                    attempt + 1,
                    max_retries,
                    delay,
                )
                time.sleep(delay)
                continue

            if resp.status_code != 200:
                logger.warning("Zdroj '%s' vrátil neočekávaný status HTTP %s – přeskakuji.", source_name, resp.status_code)
                return None

            return resp.content

        except (requests.Timeout, requests.ConnectionError) as exc:
            delay = (2 ** attempt) * 1.5 + random.uniform(0.2, 0.8)
            logger.warning(
                "Timeout/síťová chyba pro '%s' (pokus %d/%d): %s – čekám %.1fs…",
                source_name,
                attempt + 1,
                max_retries,
                exc,
                delay,
            )
            time.sleep(delay)
        except requests.RequestException as exc:
            logger.warning("Chyba požadavku pro '%s': %s – přeskakuji.", source_name, exc)
            return None

    logger.warning("Zdroj '%s' selhal po %d pokusech – přeskakuji.", source_name, max_retries)
    return None


def _parse_entry_datetime(entry: Any) -> datetime | None:
    for field in ("published_parsed", "updated_parsed"):
        parsed = entry.get(field)
        if parsed:
            try:
                return datetime(*parsed[:6], tzinfo=timezone.utc)
            except (TypeError, ValueError):
                pass
    for field in ("published", "updated"):
        raw = entry.get(field)
        if raw:
            try:
                dt = parsedate_to_datetime(raw)
                return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
            except (TypeError, ValueError):
                pass
    return None


def _normalize_title_tokens(title: str) -> set[str]:
    clean = NON_WORD_RE.sub(" ", title.lower())
    return {tok for tok in clean.split() if len(tok) > 2}


def _is_duplicate(tokens: set[str], existing_token_sets: list[set[str]], threshold: float = 0.62) -> bool:
    if not tokens:
        return True
    for existing in existing_token_sets:
        union = tokens | existing
        if not union:
            continue
        jaccard = len(tokens & existing) / len(union)
        if jaccard >= threshold:
            return True
    return False


def _parse_feed_source(source: dict[str, Any], cutoff_utc: datetime, max_items: int = 18) -> list[NewsItem]:
    raw_bytes = _fetch_rss_bytes(source["url"], source["name"])
    if not raw_bytes:
        return []

    feed = feedparser.parse(raw_bytes)
    if getattr(feed, "bozo", False) and not feed.entries:
        logger.warning("Zdroj '%s' nemá platný XML/RSS obsah – přeskakuji.", source["name"])
        return []

    items: list[NewsItem] = []
    now_utc = datetime.now(timezone.utc)

    for entry in feed.entries:
        title = _clean_text(entry.get("title"), max_len=200)
        link = (entry.get("link") or "").strip()
        if not title or not link:
            continue

        # Google News vkládá na konec titulku " - Název média"
        display_source = source["name"]
        if "news.google.com" in source["url"] and " - " in title:
            parts = title.rsplit(" - ", 1)
            if len(parts[0]) >= 18:
                title = parts[0].strip()
                display_source = parts[1].strip()

        pub_dt = _parse_entry_datetime(entry)
        if pub_dt is not None:
            if pub_dt < cutoff_utc:
                continue
            if pub_dt > now_utc + timedelta(hours=2):
                pub_dt = now_utc
        else:
            pub_dt = now_utc

        summary = _clean_text(entry.get("summary") or entry.get("description") or "")
        # Odstraníme nadbytečnou duplicitní kopii titulku v Google News popisku
        if summary.lower().startswith(title.lower()[:40]):
            summary = ""

        items.append(
            NewsItem(
                title=title,
                summary=summary,
                link=link,
                source=display_source,
                source_id=source["id"],
                category_hint=source.get("category_hint", "general"),
                published_at=pub_dt.astimezone(PRAGUE_TZ).isoformat(),
                priority=int(source.get("priority", 2)),
            )
        )
        if len(items) >= max_items:
            break

    logger.info("Zdroj '%s': načteno %d čerstvých článků.", source["name"], len(items))
    return items


def fetch_all_news(hours_back: int = 28, min_required_items: int = 8) -> dict[str, Any]:
    """Stáhne, deduplikuje a validuje zprávy za posledních ~24 hodin (s bezpečnou rezervou)."""
    now_prague = datetime.now(PRAGUE_TZ)
    cutoff_utc = datetime.now(timezone.utc) - timedelta(hours=hours_back)

    all_raw: list[NewsItem] = []
    active_sources: list[str] = []
    skipped_sources: list[str] = []

    for src in RSS_SOURCES:
        entries = _parse_feed_source(src, cutoff_utc=cutoff_utc)
        if entries:
            all_raw.extend(entries)
            active_sources.append(src["name"])
        else:
            skipped_sources.append(src["name"])

    # Pokud primární zdroje nedaly dost zpráv, zapojíme záložní kanály
    if len(all_raw) < min_required_items:
        logger.warning("Primární zdroje vrátily jen %d zpráv – aktivuji záložní RSS kanály.", len(all_raw))
        for fb in FALLBACK_RSS_SOURCES:
            entries = _parse_feed_source(fb, cutoff_utc=cutoff_utc)
            if entries:
                all_raw.extend(entries)
                active_sources.append(fb["name"])
            else:
                skipped_sources.append(fb["name"])

    # Pokud je pondělí ráno / svátek a 28h okno bylo příliš úzké, jednou rozšíříme okno na 48h
    if len(all_raw) < 4:
        logger.warning("Příliš málo zpráv v %dh okně (%d) – rozšiřuji na 48 hodin.", hours_back, len(all_raw))
        wider_cutoff = datetime.now(timezone.utc) - timedelta(hours=48)
        for src in RSS_SOURCES + FALLBACK_RSS_SOURCES:
            entries = _parse_feed_source(src, cutoff_utc=wider_cutoff, max_items=10)
            all_raw.extend(entries)

    # Seřadíme podle priority zdroje a čerstvosti, poté deduplikujeme
    all_raw.sort(key=lambda item: (item.priority, item.published_at), reverse=False)
    all_raw.sort(key=lambda item: item.priority)

    deduped: list[NewsItem] = []
    seen_tokens: list[set[str]] = []
    seen_links: set[str] = set()

    for item in all_raw:
        if item.link in seen_links:
            continue
        tokens = _normalize_title_tokens(item.title)
        if _is_duplicate(tokens, seen_tokens):
            continue
        seen_links.add(item.link)
        seen_tokens.append(tokens)
        deduped.append(item)

    if not deduped:
        raise RuntimeError("Nepodařilo se stáhnout žádné platné zprávy ze žádného RSS zdroje.")

    # Omezíme na rozumný počet nejrelevantnějších zpráv pro Gemini kontext
    selected = deduped[:65]

    return {
        "fetched_at": now_prague.isoformat(),
        "date": now_prague.strftime("%Y-%m-%d"),
        "count": len(selected),
        "active_sources": sorted(set(active_sources)),
        "skipped_sources": sorted(set(skipped_sources)),
        "items": [item.to_dict() for item in selected],
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
    result = fetch_all_news()
    print(f"Datum: {result['date']} | Článků: {result['count']} | Aktivní zdroje: {len(result['active_sources'])}")
    for sample in result["items"][:6]:
        print(f"- [{sample['source']}] {sample['title']}")
