"""Volitelná kontrola mimořádných akutních zpráv (Breaking News) s odesláním Web Push notifikace.

Zapíná se proměnnou prostředí ENABLE_BREAKING_ALERTS=true nebo v config/settings.json (breaking_alerts.enabled).
Sleduje:
1) Výrazné denní skoky/propady měn (ČNB) nebo hlavních akcií na Pražské burze.
2) Mimořádné titulky za poslední 3 hodiny (např. překvapivé rozhodnutí ČNB o sazbách, krach banky, nouzové zásahy),
   s volitelným ověřením přes Gemini, aby nedocházelo k planým poplachům.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
from datetime import datetime
from typing import Any

from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from config import DATA_DIR, PRAGUE_TZ, load_settings
from fetch_markets import fetch_market_snapshot
from fetch_news import fetch_all_news
from generate_briefing import GEMINI_MODELS, create_gemini_client, discover_fallback_models
from notify import send_breaking_notification

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
)
logger = logging.getLogger("breaking_news")

STATE_PATH = DATA_DIR / "breaking_state.json"

URGENT_KEYWORDS = (
    "mimořádné zasedání čnb",
    "čnb překvapivě",
    "čnb nečekaně",
    "náhlý propad",
    "prudký propad",
    "zastavení obchodování",
    "krach banky",
    "platební neschopnost",
    "nouzový stav",
    "mimořádná daň",
    "zmrazení sazeb",
)


class BreakingDecision(BaseModel):
    is_breaking: bool = Field(description="True jen pokud jde o skutečně zásadní, mimořádnou událost s okamžitým dopadem.")
    title: str = Field(description="Krátký jasný titulek pro notifikaci (max 65 znaků).")
    summary: str = Field(description="Jedna výstižná věta s praktickým dopadem (max 160 znaků).")


def _load_state() -> dict[str, Any]:
    if not STATE_PATH.exists():
        return {"updated_at": None, "sent_ids": [], "latest_alert": None}
    try:
        data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {
                "updated_at": data.get("updated_at"),
                "sent_ids": list(data.get("sent_ids", [])),
                "latest_alert": data.get("latest_alert"),
            }
    except Exception:
        pass
    return {"updated_at": None, "sent_ids": [], "latest_alert": None}


def _save_state(sent_ids: set[str], latest_alert: dict[str, Any] | None) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    trimmed = sorted(sent_ids)[-50:]
    STATE_PATH.write_text(
        json.dumps(
            {
                "updated_at": datetime.now(PRAGUE_TZ).isoformat(),
                "sent_ids": trimmed,
                "latest_alert": latest_alert,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def _alert_id(kind: str, key: str) -> str:
    today = datetime.now(PRAGUE_TZ).strftime("%Y-%m-%d")
    digest = hashlib.sha1(f"{today}:{kind}:{key.lower()}".encode("utf-8")).hexdigest()[:12]
    return f"{today}_{kind}_{digest}"


def _detect_market_shocks(settings: dict[str, Any]) -> list[tuple[str, str, str]]:
    cfg = settings.get("breaking_alerts", {})
    fx_limit = float(cfg.get("fx_threshold_pct", 1.8))
    stock_limit = float(cfg.get("stock_threshold_pct", 5.0))

    markets = fetch_market_snapshot()
    alerts: list[tuple[str, str, str]] = []

    for cur in markets.get("currencies", []):
        chg = cur.get("change_pct")
        if chg is not None and abs(float(chg)) >= fx_limit:
            direction = "posílilo" if chg > 0 else "oslabilo"
            aid = _alert_id("fx", cur["code"])
            alerts.append(
                (
                    aid,
                    f"Výrazný pohyb kurzu {cur['code']} ({chg:+.2f} %)",
                    f"{cur['name']} dnes {direction} na {cur['rate']:.2f} Kč ({chg:+.2f} % podle ČNB).",
                )
            )

    for stk in markets.get("stocks", []):
        chg = stk.get("change_pct")
        if chg is not None and abs(float(chg)) >= stock_limit:
            direction = "vyskočily" if chg > 0 else "propadly"
            unit = "€" if stk.get("currency") == "EUR" else "Kč"
            aid = _alert_id("stock", stk["symbol"])
            alerts.append(
                (
                    aid,
                    f"Prudký pohyb akcie {stk['name']} ({chg:+.2f} %)",
                    f"Akcie {stk['name']} dnes {direction} o {chg:+.2f} % na {stk['price']} {unit}.",
                )
            )

    return alerts


def _detect_urgent_news() -> list[tuple[str, str, str]]:
    bundle = fetch_all_news(hours_back=3, min_required_items=1)
    candidates = []
    for item in bundle.get("items", []):
        blob = f"{item.get('title', '')} {item.get('summary', '')}".lower()
        if any(kw in blob for kw in URGENT_KEYWORDS):
            candidates.append(item)

    if not candidates:
        return []

    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        top = candidates[0]
        return [(_alert_id("news", top["title"]), top["title"][:65], f"Zdroj: {top['source']}")]

    try:
        client = create_gemini_client(api_key, timeout_ms=30_000)
        prompt = (
            "Vyhodnoť, zda následující čerstvé české ekonomické zprávy obsahují SKUTEČNĚ mimořádnou akutní událost "
            "(např. nečekané mimořádné rozhodnutí ČNB o sazbách, krach významné banky, náhlý šok na trhu), "
            "kvůli které stojí za to vyrušit uživatele mimořádnou push notifikací. Běžné denní zprávy označ jako is_breaking=false.\n\n"
            + json.dumps(candidates[:5], ensure_ascii=False)
        )
        candidate_models = list(GEMINI_MODELS)
        resp = None
        for model_name in candidate_models:
            try:
                resp = client.models.generate_content(
                    model=model_name,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        temperature=0.1,
                        response_mime_type="application/json",
                        response_schema=BreakingDecision,
                    ),
                )
                break
            except Exception as exc:
                logger.warning("Breaking News model '%s' selhal: %s", model_name, exc)

        if resp is None:
            for model_name in discover_fallback_models(client, exclude=set(candidate_models))[:3]:
                try:
                    resp = client.models.generate_content(
                        model=model_name,
                        contents=prompt,
                        config=types.GenerateContentConfig(
                            temperature=0.1,
                            response_mime_type="application/json",
                            response_schema=BreakingDecision,
                        ),
                    )
                    break
                except Exception as exc:
                    logger.warning("Breaking News fallback model '%s' selhal: %s", model_name, exc)

        if resp is not None and resp.text:
            decision = BreakingDecision.model_validate_json(resp.text)
            if decision.is_breaking:
                return [(_alert_id("news", decision.title), decision.title, decision.summary)]
    except Exception as exc:
        logger.warning("Ověření Breaking News přes Gemini selhalo: %s", exc)

    return []


def main() -> None:
    settings = load_settings()
    env_flag = os.getenv("ENABLE_BREAKING_ALERTS", "").strip().lower()
    enabled = env_flag == "true" or (env_flag != "false" and bool(settings.get("breaking_alerts", {}).get("enabled", False)))

    if not enabled:
        logger.info("Breaking News notifikace jsou vypnuté (ENABLE_BREAKING_ALERTS != true) – končím.")
        return

    state = _load_state()
    sent_ids = set(state.get("sent_ids", []))
    latest_alert = state.get("latest_alert")
    alerts = _detect_market_shocks(settings) + _detect_urgent_news()
    new_sent = False

    for aid, title, summary in alerts:
        if aid in sent_ids:
            logger.info("Upozornění %s už bylo odesláno – přeskakuji.", aid)
            continue
        logger.info("Odesílám mimořádnou notifikaci: %s", title)
        res = send_breaking_notification(title=title, summary=summary)
        logger.info("Breaking Web Push výsledek: %s", res)
        sent_ids.add(aid)
        latest_alert = {
            "id": aid,
            "title": title,
            "summary": summary,
            "published_at": datetime.now(PRAGUE_TZ).isoformat(),
        }
        new_sent = True

    if new_sent:
        _save_state(sent_ids, latest_alert)
    else:
        logger.info("Žádné nové mimořádné události k odeslání.")


if __name__ == "__main__":
    main()
