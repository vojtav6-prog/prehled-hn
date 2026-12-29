"""Nativní Web Push notifikace zdarma přes pywebpush s automatickým registrem odběratelů (Google Apps Script).

Načítá odběratele z:
1) Google Apps Script registru: GET {PUSH_REGISTRY_URL}?token={PUSH_REGISTRY_TOKEN} -> {"ok": true, "subscriptions": [...]}
2) Záložního env secretu PUSH_SUBSCRIPTIONS (pokud je vyplněn)
Odběratele deduplikuje podle endpointu a při HTTP 404/410 automaticky odhlásí neplatný endpoint z registru.
"""

from __future__ import annotations

import json
import logging
import os
from typing import Any

import requests
from pywebpush import WebPushException, webpush

logger = logging.getLogger(__name__)


def _normalize_subscription_item(item: Any) -> dict[str, Any] | None:
    """Převede položku (dict nebo JSON string) na validní PushSubscription dict."""
    if isinstance(item, str):
        try:
            item = json.loads(item)
        except json.JSONDecodeError:
            return None
    if not isinstance(item, dict):
        return None
    if isinstance(item.get("subscription"), dict):
        item = item["subscription"]
    endpoint = item.get("endpoint")
    keys = item.get("keys")
    if isinstance(endpoint, str) and endpoint.startswith("http") and isinstance(keys, dict):
        return item
    return None


def _parse_subscriptions(raw_value: str | None) -> list[dict[str, Any]]:
    """Načte záložní PUSH_SUBSCRIPTIONS (JSON pole nebo jednotlivý objekt)."""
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

    return [sub for item in parsed if (sub := _normalize_subscription_item(item)) is not None]


def _fetch_registry_subscriptions(
    registry_url: str | None = None,
    registry_token: str | None = None,
) -> list[dict[str, Any]]:
    """Stáhne seznam přihlášených zařízení z Google Apps Script registru."""
    url = (registry_url or os.getenv("PUSH_REGISTRY_URL") or "").strip()
    token = (registry_token or os.getenv("PUSH_REGISTRY_TOKEN") or "").strip()

    if not url or not token:
        if url and not token:
            logger.info("PUSH_REGISTRY_TOKEN není nastaven – načítání z Google Apps Script registru přeskakuji.")
        return []

    try:
        logger.info("Načítám Web Push odběratele z Google Apps Script registru (vč. sledování HTTP 302)…")
        resp = requests.get(
            url,
            params={"token": token},
            timeout=20,
            allow_redirects=True,
        )
        if resp.status_code != 200:
            logger.warning("Push registr vrátil HTTP %s: %s", resp.status_code, resp.text[:200])
            return []

        data = resp.json()
        if not isinstance(data, dict) or not data.get("ok"):
            logger.warning("Push registr nevrátil ok=true: %s", str(data)[:200])
            return []

        raw_list = data.get("subscriptions", [])
        if not isinstance(raw_list, list):
            return []

        valid = [sub for item in raw_list if (sub := _normalize_subscription_item(item)) is not None]
        logger.info(
            "Google Apps Script registr: nalezeno %d validních odběratelů (z %d záznamů).",
            len(valid),
            len(raw_list),
        )
        return valid
    except Exception as exc:
        logger.warning("Načtení odběratelů z Push registru selhalo: %s", exc)
        return []


def _cleanup_expired_in_registry(
    subscription: dict[str, Any],
    registry_url: str | None = None,
    registry_token: str | None = None,
) -> None:
    """Automaticky odhlásí neplatný (404/410) endpoint z Google Apps Script registru."""
    url = (registry_url or os.getenv("PUSH_REGISTRY_URL") or "").strip()
    if not url:
        return
    token = (registry_token or os.getenv("PUSH_REGISTRY_TOKEN") or "").strip()
    payload: dict[str, Any] = {
        "action": "unsubscribe",
        "subscription": subscription,
        "endpoint": subscription.get("endpoint", ""),
    }
    if token:
        payload["token"] = token

    try:
        requests.post(
            url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "text/plain;charset=utf-8"},
            timeout=15,
            allow_redirects=True,
        )
        logger.info("Neplatný endpoint automaticky odhlášen z Push registru.")
    except Exception as exc:
        logger.warning("Nepodařilo se odhlásit expirovaný endpoint z registru: %s", exc)


def collect_all_subscriptions(
    subscriptions_json: str | None = None,
    registry_url: str | None = None,
    registry_token: str | None = None,
) -> list[dict[str, Any]]:
    """Zkombinuje odběratele z Google Apps Script registru a fallback PUSH_SUBSCRIPTIONS bez duplicit."""
    combined = _fetch_registry_subscriptions(registry_url=registry_url, registry_token=registry_token)
    combined.extend(_parse_subscriptions(subscriptions_json))

    deduped: list[dict[str, Any]] = []
    seen_endpoints: set[str] = set()
    for sub in combined:
        ep = sub["endpoint"]
        if ep in seen_endpoints:
            continue
        seen_endpoints.add(ep)
        deduped.append(sub)
    return deduped


def send_web_push_to_all(
    title: str,
    body: str,
    url: str | None = None,
    tag: str = "prehled-hn-daily",
    subscriptions_json: str | None = None,
) -> dict[str, int]:
    """Odešle Web Push notifikaci všem unikátním odběratelům a automaticky čistí 404/410."""
    private_key = (os.getenv("VAPID_PRIVATE_KEY") or "").strip()
    subject = (os.getenv("VAPID_SUBJECT") or "mailto:prehled-hn@example.com").strip()
    target_url = (url or os.getenv("APP_URL") or "./").strip()
    subscriptions = collect_all_subscriptions(subscriptions_json=subscriptions_json)

    if not private_key:
        logger.info("VAPID_PRIVATE_KEY není nastaven – Web Push notifikaci přeskakuji.")
        return {"sent": 0, "failed": 0, "cleaned": 0, "total": len(subscriptions)}

    if not subscriptions:
        logger.info("Žádní registrovaní Web Push odběratelé.")
        return {"sent": 0, "failed": 0, "cleaned": 0, "total": 0}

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
    cleaned = 0

    for idx, sub in enumerate(subscriptions, start=1):
        try:
            webpush(
                subscription_info=sub,
                data=payload,
                vapid_private_key=private_key,
                vapid_claims={"sub": subject},
                ttl=60 * 60 * 6,
            )
            sent += 1
            logger.info("Web Push doručen odběrateli #%d/%d.", idx, len(subscriptions))
        except WebPushException as exc:
            failed += 1
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status in (404, 410):
                logger.warning(
                    "Odběratel #%d má neplatný/odinstalovaný odběr (HTTP %s) – čistím v registru.",
                    idx,
                    status,
                )
                _cleanup_expired_in_registry(sub)
                cleaned += 1
            else:
                logger.warning("Web Push pro odběratele #%d selhal (HTTP %s): %s", idx, status, exc)
        except Exception as exc:
            failed += 1
            logger.warning("Neočekávaná chyba při odesílání Web Push #%d: %s", idx, exc)

    logger.info(
        "Web Push souhrn: nalezeno=%d, odesláno=%d, selhalo=%d, vyčištěno_404_410=%d",
        len(subscriptions),
        sent,
        failed,
        cleaned,
    )
    return {"sent": sent, "failed": failed, "cleaned": cleaned, "total": len(subscriptions)}


def send_morning_notification(edition: dict[str, Any], app_url: str | None = None) -> dict[str, int]:
    """Odešle ranní Web Push notifikaci všem přihlášeným zařízením."""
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
