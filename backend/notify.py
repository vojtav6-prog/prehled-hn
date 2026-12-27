"""Bezplatné ranní push notifikace na telefon přes ntfy.sh."""

from __future__ import annotations

import logging
import os
from typing import Any

import requests

logger = logging.getLogger(__name__)

NTFY_ENDPOINT = "https://ntfy.sh/"


def send_morning_notification(
    edition: dict[str, Any],
    ntfy_topic: str | None = None,
    app_url: str | None = None,
) -> bool:
    """Odešle push notifikaci přes ntfy.sh JSON API (plná podpora české diakritiky)."""
    topic = (ntfy_topic or os.getenv("NTFY_TOPIC") or "").strip()
    if not topic:
        logger.info("NTFY_TOPIC není nastaven – push notifikaci přeskakuji.")
        return False

    click_url = (app_url or os.getenv("APP_URL") or "").strip()
    display_date = edition.get("display_date", edition.get("date", ""))
    headline = edition.get("edition_headline", "Ranní ekonomický přehled je připraven")
    teaser = edition.get("edition_teaser", "")
    duration_sec = int(edition.get("audio", {}).get("duration_sec", 0))
    mins = max(1, round(duration_sec / 60)) if duration_sec else 5

    body_lines = [headline]
    if teaser:
        body_lines.append(teaser)
    body_lines.append(f"Poslech: ~{mins} min • Klepnutím spustíte Přehled HN")

    payload: dict[str, Any] = {
        "topic": topic,
        "title": f"Přehled HN – {display_date}",
        "message": "\n".join(body_lines),
        "priority": 3,
        "tags": ["newspaper", "headphones"],
    }
    if click_url:
        payload["click"] = click_url
        payload["actions"] = [
            {
                "action": "view",
                "label": "Otevřít briefing",
                "url": click_url,
                "clear": True,
            }
        ]

    try:
        resp = requests.post(NTFY_ENDPOINT, json=payload, timeout=15)
        if 200 <= resp.status_code < 300:
            logger.info("Push notifikace úspěšně odeslána na ntfy.sh/%s.", topic)
            return True
        logger.warning("ntfy.sh vrátil HTTP %s: %s", resp.status_code, resp.text[:200])
        return False
    except requests.RequestException as exc:
        logger.warning("Odeslání notifikace přes ntfy.sh selhalo: %s", exc)
        return False
