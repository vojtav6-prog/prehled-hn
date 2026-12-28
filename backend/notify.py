"""Nativní Web Push notifikace zdarma přes pywebpush s podporou více odběratelů (rodina)."""

from __future__ import annotations

import json
import logging
import os
from typing import Any

from pywebpush import WebPushException, webpush

logger = logging.getLogger(__name__)


def _parse_subscriptions(raw_value: str | None) -> list[dict[str, Any]]:
    """Načte PUSH_SUBSCRIPTIONS jako JSON pole odběratelů (přijme i jednotlivý objekt)."""
    raw = (raw_value or os.getenv("PUSH_SUBSCRIPTIONS") or "").strip()
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        logger.warning("PUSH_SUBSCRIPTIONS neobsahuje platný JSON: %s", exc)
        return []

    if isinstance(parsed, dict):
        parsed = [parsed]
    if not isinstance(parsed, list):
        logger.warning("PUSH_SUBSCRIPTIONS musí být JSON pole objektů PushSubscription.")
        return []

    valid = [
        item
        for item in parsed
        if isinstance(item, dict) and item.get("endpoint") and isinstance(item.get("keys"), dict)
    ]
    return valid


def send_web_push_to_all(
    title: str,
    body: str,
    url: str | None = None,
    tag: str = "prehled-hn-daily",
    subscriptions_json: str | None = None,
) -> dict[str, int]:
    """Odešle Web Push notifikaci všem odběratelům v poli PUSH_SUBSCRIPTIONS."""
    private_key = (os.getenv("VAPID_PRIVATE_KEY") or "").strip()
    subject = (os.getenv("VAPID_SUBJECT") or "mailto:prehled-hn@example.com").strip()
    target_url = (url or os.getenv("APP_URL") or "./").strip()
    subscriptions = _parse_subscriptions(subscriptions_json)

    if not private_key:
        logger.info("VAPID_PRIVATE_KEY není nastaven – Web Push notifikaci přeskakuji.")
        return {"sent": 0, "failed": 0, "total": len(subscriptions)}

    if not subscriptions:
        logger.info("PUSH_SUBSCRIPTIONS je prázdné – žádní registrovaní odběratelé.")
        return {"sent": 0, "failed": 0, "total": 0}

    payload = json.dumps(
        {
            "title": title,
            "body": body,
            "url": target_url,
            "tag": tag,
        },
        ensure_ascii=False,
    )

    sent = 0
    failed = 0

    for idx, sub in enumerate(subscriptions, start=1):
        try:
            webpush(
                subscription_info=sub,
                data=payload,
                vapid_private_key=private_key,
                vapid_claims={"sub": subject},
                ttl=60 * 60 * 6,  # platnost doručení 6 hodin
            )
            sent += 1
            logger.info("Web Push doručen odběrateli #%d/%d.", idx, len(subscriptions))
        except WebPushException as exc:
            failed += 1
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status in (404, 410):
                logger.warning(
                    "Odběratel #%d má neplatný/expirovaný odběr (HTTP %s) – doporučeno odebrat z PUSH_SUBSCRIPTIONS.",
                    idx,
                    status,
                )
            else:
                logger.warning("Web Push pro odběratele #%d selhal (HTTP %s): %s", idx, status, exc)
        except Exception as exc:
            failed += 1
            logger.warning("Neočekávaná chyba při odesílání Web Push #%d: %s", idx, exc)

    return {"sent": sent, "failed": failed, "total": len(subscriptions)}


def send_morning_notification(edition: dict[str, Any], app_url: str | None = None) -> dict[str, int]:
    """Odešle ranní Web Push notifikaci všem členům rodiny."""
    display_date = edition.get("display_date", edition.get("date", ""))
    headline = edition.get("edition_headline", "Ranní ekonomický a realitní přehled je připraven")
    duration_sec = int(edition.get("audio", {}).get("duration_sec", 0))
    mins = max(1, round(duration_sec / 60)) if duration_sec else 5

    body = f"{headline} ({mins} min poslechu)"
    return send_web_push_to_all(
        title=f"Ranní Přehled HN · {display_date}",
        body=body,
        url=app_url or os.getenv("APP_URL"),
        tag=f"prehled-hn-{edition.get('date', 'daily')}",
    )


def send_breaking_notification(title: str, summary: str, app_url: str | None = None) -> dict[str, int]:
    """Odešle mimořádnou akutní notifikaci (Breaking News)."""
    return send_web_push_to_all(
        title=f"Mimořádná zpráva · {title}",
        body=summary,
        url=app_url or os.getenv("APP_URL"),
        tag="prehled-hn-breaking",
    )
