"""Stahování rozšířeného katalogu měn, komodit, Pražské burzy a světových akcií (včetně 90denní historie pro grafy)
a výpočet sekce Výrazné pohyby.

Všechna data jsou čistě vizuální (audio_excluded: true) a v audiu se nečtou.
"""

from __future__ import annotations

import logging
import os
import shutil
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import requests

# Na Windows s diakritikou v cestě (např. 'Přehled HN') curl_cffi uvnitř yfinance neumí otevřít cacert.pem
if os.name == "nt":
    try:
        import certifi

        cert_src = certifi.where()
        if not cert_src.isascii():
            ascii_cert = Path(tempfile.gettempdir()) / "prehled_hn_cacert.pem"
            if not ascii_cert.exists() or ascii_cert.stat().st_size != Path(cert_src).stat().st_size:
                shutil.copy2(cert_src, ascii_cert)
            os.environ.setdefault("CURL_CA_BUNDLE", str(ascii_cert))
            os.environ.setdefault("SSL_CERT_FILE", str(ascii_cert))
    except Exception:
        pass

import yfinance as yf

from config import CURRENCY_CODES, MARKET_CATALOG, MARKET_GROUPS, PRAGUE_TZ

logger = logging.getLogger(__name__)

CNB_DAILY_URL = (
    "https://www.cnb.cz/cs/financni-trhy/devizovy-trh/"
    "kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt"
)


def _parse_cnb_txt(text: str) -> tuple[str | None, dict[str, float]]:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) < 3:
        return None, {}

    header_date = lines[0].split(" ")[0]
    rates: dict[str, float] = {}
    for line in lines[2:]:
        parts = line.split("|")
        if len(parts) < 5:
            continue
        try:
            amount = float(parts[2].replace(",", "."))
            code = parts[3].strip().upper()
            rate = float(parts[4].replace(",", "."))
            if amount > 0:
                rates[code] = rate / amount
        except ValueError:
            continue
    return header_date, rates


def _fetch_cnb_for_date(target_date: datetime | None = None) -> tuple[str | None, dict[str, float]]:
    params = {}
    if target_date is not None:
        params["date"] = target_date.strftime("%d.%m.%Y")
    try:
        resp = requests.get(
            CNB_DAILY_URL,
            params=params,
            headers={"User-Agent": "PrehledHN-PWA/2.0 (+https://github.com)"},
            timeout=12,
        )
        if resp.status_code != 200:
            return None, {}
        return _parse_cnb_txt(resp.text)
    except requests.RequestException as exc:
        logger.warning("ČNB kurzovní lístek nedostupný: %s", exc)
        return None, {}


def _fetch_cnb_rates_with_delta() -> tuple[dict[str, dict[str, Any]], str | None]:
    """Vrátí mapu oficiálních ČNB kurzů a jejich denní změny pro EUR, USD, GBP, CHF."""
    latest_date_str, latest_rates = _fetch_cnb_for_date()
    if not latest_rates:
        return {}, None

    prev_rates: dict[str, float] = {}
    try:
        latest_dt = datetime.strptime(latest_date_str or "", "%d.%m.%Y")
        for days_back in range(1, 7):
            cand_dt = latest_dt - timedelta(days=days_back)
            cand_date, cand_rates = _fetch_cnb_for_date(cand_dt)
            if cand_rates and cand_date != latest_date_str:
                prev_rates = cand_rates
                break
    except ValueError:
        pass

    out: dict[str, dict[str, Any]] = {}
    for code in CURRENCY_CODES:
        val = latest_rates.get(code)
        if val is None:
            continue
        prev = prev_rates.get(code)
        chg = round(((val - prev) / prev) * 100.0, 2) if prev and prev > 0 else None
        out[code] = {"rate": round(val, 3), "change_pct": chg}
    return out, latest_date_str


def _extract_series_points(close_series: Any, decimals: int) -> tuple[list[str], list[float]]:
    if close_series is None:
        return [], []
    clean = close_series.dropna()
    if len(clean) == 0:
        return [], []

    dates: list[str] = []
    closes: list[float] = []
    round_digits = max(2, decimals)
    for idx, val in clean.items():
        try:
            fval = float(val)
            if fval <= 0:
                continue
            dt_str = idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)[:10]
            dates.append(dt_str)
            closes.append(round(fval, round_digits))
        except Exception:
            continue
    return dates, closes


def _batch_fetch_yfinance(symbols: list[str], period: str = "3mo") -> dict[str, tuple[list[str], list[float]]]:
    """Rychlé hromadné stažení 90denní historie přes yf.download + záloha po jednotlivých tickerech."""
    series_map: dict[str, tuple[list[str], list[float]]] = {}
    if not symbols:
        return series_map

    try:
        df = yf.download(
            tickers=symbols,
            period=period,
            interval="1d",
            group_by="ticker",
            auto_adjust=False,
            progress=False,
            threads=True,
        )
        if df is not None and not df.empty:
            for sym in symbols:
                try:
                    if len(symbols) == 1:
                        close_s = df["Close"]
                    elif sym in df.columns.get_level_values(0):
                        close_s = df[sym]["Close"]
                    else:
                        continue
                    dates, closes = _extract_series_points(close_s, decimals=3)
                    if closes:
                        series_map[sym] = (dates, closes)
                except Exception:
                    continue
    except Exception as exc:
        logger.warning("Hromadné stažení yfinance selhalo, přepínám na jednotlivé tickery: %s", exc)

    # Záložní stažení pro případné chybějící symboly
    missing = [s for s in symbols if s not in series_map]
    for sym in missing:
        try:
            hist = yf.Ticker(sym).history(period=period, interval="1d", auto_adjust=False)
            if hist is not None and not hist.empty and "Close" in hist:
                dates, closes = _extract_series_points(hist["Close"], decimals=3)
                if closes:
                    series_map[sym] = (dates, closes)
        except Exception as exc:
            logger.debug("Jednotlivý ticker %s selhal: %s", sym, exc)

    return series_map


def _compute_notable_movers(items: list[dict[str, Any]], max_items: int = 4) -> list[dict[str, Any]]:
    """Vybere 3–4 nejvýraznější denní nebo týdenní cenové pohyby z celého katalogu."""
    thresholds = {
        "fx": (0.65, 1.4),
        "index": (1.4, 3.2),
        "commodity": (1.8, 4.0),
        "stock": (2.8, 6.0),
        "crypto": (3.8, 8.0),
    }

    scored: list[tuple[float, dict[str, Any]]] = []
    for item in items:
        if item.get("price") is None:
            continue
        day_chg = item.get("change_pct")
        week_chg = item.get("week_change_pct")
        day_lim, week_lim = thresholds.get(item.get("kind", "stock"), (2.8, 6.0))

        day_ratio = abs(day_chg) / day_lim if isinstance(day_chg, (int, float)) else 0.0
        week_ratio = abs(week_chg) / week_lim if isinstance(week_chg, (int, float)) else 0.0

        if day_ratio < 1.0 and week_ratio < 1.0:
            continue

        if day_ratio >= week_ratio and isinstance(day_chg, (int, float)):
            direction = "skok" if day_chg > 0 else "propad"
            reason = f"Denní {direction} {day_chg:+.2f} %".replace(".", ",")
            score = day_ratio
            highlight_pct = day_chg
            basis = "1D"
        else:
            direction = "růst" if (week_chg or 0) > 0 else "pokles"
            reason = f"Týdenní {direction} {week_chg:+.2f} %".replace(".", ",")
            score = week_ratio
            highlight_pct = week_chg
            basis = "1T"

        scored.append(
            (
                score,
                {
                    "id": item["id"],
                    "name": item["name"],
                    "symbol": item["symbol"],
                    "group": item["group"],
                    "price": item["price"],
                    "currency": item["currency"],
                    "decimals": item["decimals"],
                    "change_pct": day_chg,
                    "week_change_pct": week_chg,
                    "highlight_pct": highlight_pct,
                    "basis": basis,
                    "reason": reason,
                },
            )
        )

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [entry for _, entry in scored[:max_items]]


def fetch_market_snapshot(catalog: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Stáhne kompletní katalog trhů (Měny & komodity, Pražská burza, Svět) + 90denní historii + Výrazné pohyby."""
    now_prague = datetime.now(PRAGUE_TZ)
    entries = catalog or MARKET_CATALOG

    # 1. Oficiální ČNB kurzy pro přesné denní hodnoty CZK párů
    cnb_map, cnb_date = _fetch_cnb_rates_with_delta()

    # 2. Hromadné stažení 90denní historie pro všechny primární symboly (a případné fallbacky)
    primary_symbols = [e["symbol"] for e in entries]
    series_map = _batch_fetch_yfinance(primary_symbols, period="3mo")

    # Fallback symboly pro položky, které v primární dávce nebyly nalezeny
    fallback_needed: list[str] = []
    for e in entries:
        if e["symbol"] not in series_map:
            fallback_needed.extend(e.get("fallbacks", []))
    if fallback_needed:
        series_map.update(_batch_fetch_yfinance(fallback_needed, period="3mo"))

    items: list[dict[str, Any]] = []
    legacy_currencies: list[dict[str, Any]] = []
    legacy_stocks: list[dict[str, Any]] = []

    for entry in entries:
        try:
            candidates = [entry["symbol"], *entry.get("fallbacks", [])]
            used_symbol = entry["symbol"]
            dates: list[str] = []
            closes: list[float] = []

            for sym in candidates:
                if sym in series_map and series_map[sym][1]:
                    used_symbol = sym
                    dates, closes = series_map[sym]
                    break

            price: float | None = None
            change_pct: float | None = None
            week_change_pct: float | None = None
            decimals = int(entry.get("decimals", 2))

            if closes:
                price = round(closes[-1], decimals if decimals > 0 else 1)
                if len(closes) >= 2 and closes[-2] > 0:
                    change_pct = round(((closes[-1] - closes[-2]) / closes[-2]) * 100.0, 2)
                ref_idx = max(0, len(closes) - 6)
                if len(closes) >= 3 and closes[ref_idx] > 0:
                    week_change_pct = round(((closes[-1] - closes[ref_idx]) / closes[ref_idx]) * 100.0, 2)

            cnb_code = entry.get("cnb_code")
            if cnb_code and cnb_code in cnb_map:
                cnb_info = cnb_map[cnb_code]
                price = round(cnb_info["rate"], 3)
                if cnb_info["change_pct"] is not None:
                    change_pct = cnb_info["change_pct"]
                if closes:
                    closes[-1] = round(price, 3)

            if price is None:
                logger.warning("Titul %s (%s) nebyl dostupný – přeskakuji.", entry["name"], used_symbol)
                continue

            period_min = round(min(closes), max(2, decimals)) if closes else price
            period_max = round(max(closes), max(2, decimals)) if closes else price

            item_obj = {
                "id": entry["id"],
                "symbol": used_symbol,
                "name": entry["name"],
                "group": entry["group"],
                "kind": entry.get("kind", "stock"),
                "currency": entry.get("currency", "USD"),
                "decimals": decimals,
                "default_pinned": bool(entry.get("default_pinned", False)),
                "price": price,
                "change_pct": change_pct,
                "week_change_pct": week_change_pct,
                "period_min": period_min,
                "period_max": period_max,
                "dates": dates[-65:],
                "closes": closes[-65:],
            }
            items.append(item_obj)

            if cnb_code:
                legacy_currencies.append(
                    {
                        "code": cnb_code,
                        "name": entry["name"],
                        "rate": price,
                        "unit": "Kč",
                        "change_pct": change_pct,
                        "source": "ČNB",
                    }
                )
            elif entry["group"] == "prague" and entry.get("kind") == "stock":
                legacy_stocks.append(
                    {
                        "symbol": used_symbol,
                        "name": entry["name"],
                        "price": price,
                        "currency": entry.get("currency", "CZK"),
                        "change_pct": change_pct,
                    }
                )
        except Exception as exc:
            logger.warning("Zpracování titulu '%s' selhalo – přeskakuji: %s", entry.get("name"), exc)
            continue

    try:
        notable_movers = _compute_notable_movers(items, max_items=4)
    except Exception as exc:
        logger.warning("Výpočet výrazných pohybů selhal – přeskakuji: %s", exc)
        notable_movers = []
    logger.info("Tržní data načtena: %d titulů, %d výrazných pohybů.", len(items), len(notable_movers))

    return {
        "as_of": now_prague.isoformat(),
        "cnb_date": cnb_date or now_prague.strftime("%d.%m.%Y"),
        "audio_excluded": True,
        "groups": MARKET_GROUPS,
        "items": items,
        "notable_movers": notable_movers,
        "currencies": legacy_currencies,
        "stocks": legacy_stocks,
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
    snap = fetch_market_snapshot()
    print(f"Celkem staženo titulů: {len(snap['items'])} / {len(MARKET_CATALOG)}")
    for it in snap["items"]:
        print(f"  [{it['group']:22}] {it['name']:18} ({it['symbol']:8}) = {it['price']} {it['currency']} | 1D={it['change_pct']}% | 1T={it['week_change_pct']}% | bodů={len(it['closes'])}")
    print("Výrazné pohyby:", [(m["name"], m["reason"]) for m in snap["notable_movers"]])
