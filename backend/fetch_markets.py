"""Stahování kurzů měn (ČNB + fallback) a akcií Pražské burzy (yfinance).

Všechna tato data jsou určena primárně pro vizuální přehled v aplikaci
a v audio briefingu se standardně NEPŘEČÍTAJÍ.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any

import requests
import yfinance as yf

from config import CURRENCY_CODES, PRAGUE_TZ

logger = logging.getLogger(__name__)

CNB_DAILY_URL = (
    "https://www.cnb.cz/cs/financni-trhy/devizovy-trh/"
    "kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt"
)

CURRENCY_NAMES = {
    "EUR": "Euro",
    "USD": "Americký dolar",
    "GBP": "Britská libra",
    "CHF": "Švýcarský frank",
}


def _parse_cnb_txt(text: str) -> tuple[str | None, dict[str, float]]:
    """Zpracuje oficiální denni_kurz.txt z ČNB do mapy {kód: kurz_za_1_jednotku}."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) < 3:
        return None, {}

    header_date = lines[0].split(" ")[0]  # např. 27.12.2026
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
            headers={"User-Agent": "PrehledHN-PWA/1.0 (+https://github.com)"},
            timeout=12,
        )
        if resp.status_code != 200:
            return None, {}
        return _parse_cnb_txt(resp.text)
    except requests.RequestException as exc:
        logger.warning("ČNB kurzovní lístek nedostupný: %s", exc)
        return None, {}


def _fetch_currencies_frankfurter() -> list[dict[str, Any]]:
    """Bezplatný záložní zdroj kurzů (ECB přes Frankfurter API)."""
    results: list[dict[str, Any]] = []
    try:
        today_resp = requests.get("https://api.frankfurter.app/latest?from=CZK&to=EUR,USD,GBP,CHF", timeout=10)
        if today_resp.status_code != 200:
            return results
        payload = today_resp.json()
        rates = payload.get("rates", {})
        for code in CURRENCY_CODES:
            inv = rates.get(code)
            if inv and inv > 0:
                czk_rate = round(1.0 / float(inv), 3)
                results.append(
                    {
                        "code": code,
                        "name": CURRENCY_NAMES.get(code, code),
                        "rate": czk_rate,
                        "unit": "Kč",
                        "change_pct": None,
                        "source": "ECB (fallback)",
                    }
                )
    except Exception as exc:
        logger.warning("Fallback Frankfurter selhal: %s", exc)
    return results


def fetch_currencies() -> tuple[list[dict[str, Any]], str | None]:
    """Vrátí kurzy EUR, USD, GBP, CHF v CZK včetně denní procentuální změny."""
    latest_date_str, latest_rates = _fetch_cnb_for_date()
    if not latest_rates:
        return _fetch_currencies_frankfurter(), None

    # Zjistíme předchozí obchodní den pro přesnou denní změnu
    prev_rates: dict[str, float] = {}
    try:
        latest_dt = datetime.strptime(latest_date_str or "", "%d.%m.%Y")
        for days_back in range(1, 7):
            candidate_dt = latest_dt - timedelta(days=days_back)
            cand_date_str, cand_rates = _fetch_cnb_for_date(candidate_dt)
            if cand_rates and cand_date_str != latest_date_str:
                prev_rates = cand_rates
                break
    except ValueError:
        pass

    currencies: list[dict[str, Any]] = []
    for code in CURRENCY_CODES:
        val = latest_rates.get(code)
        if val is None:
            continue
        prev = prev_rates.get(code)
        change_pct = None
        if prev and prev > 0:
            change_pct = round(((val - prev) / prev) * 100.0, 2)
        currencies.append(
            {
                "code": code,
                "name": CURRENCY_NAMES.get(code, code),
                "rate": round(val, 3),
                "unit": "Kč",
                "change_pct": change_pct,
                "source": "ČNB",
            }
        )

    return currencies, latest_date_str


def _fetch_single_stock(symbol: str) -> tuple[float | None, float | None]:
    """Vrátí (poslední cena, denní změna v %) přes yfinance."""
    try:
        ticker = yf.Ticker(symbol)
        hist = ticker.history(period="5d", auto_adjust=False)
        if hist is None or hist.empty or "Close" not in hist:
            return None, None
        closes = hist["Close"].dropna()
        if len(closes) == 0:
            return None, None
        last_close = float(closes.iloc[-1])
        change_pct = None
        if len(closes) >= 2:
            prev_close = float(closes.iloc[-2])
            if prev_close > 0:
                change_pct = round(((last_close - prev_close) / prev_close) * 100.0, 2)
        return round(last_close, 2), change_pct
    except Exception as exc:
        logger.debug("Ticker %s selhal: %s", symbol, exc)
        return None, None


def fetch_stocks(tickers_config: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Stáhne kurzy vybraných akcií Pražské burzy / českých titulů."""
    stocks: list[dict[str, Any]] = []

    for entry in tickers_config:
        primary_symbol = entry["symbol"]
        candidates = [primary_symbol, *entry.get("fallbacks", [])]

        price: float | None = None
        change_pct: float | None = None
        used_symbol = primary_symbol

        for sym in candidates:
            price, change_pct = _fetch_single_stock(sym)
            if price is not None:
                used_symbol = sym
                break

        stocks.append(
            {
                "symbol": used_symbol,
                "name": entry["name"],
                "price": price,
                "currency": entry.get("currency", "CZK"),
                "change_pct": change_pct,
            }
        )

    return stocks


def fetch_market_snapshot(tickers_config: list[dict[str, Any]]) -> dict[str, Any]:
    """Vrátí kompletní vizuální přehled trhů (měny + akcie)."""
    now_prague = datetime.now(PRAGUE_TZ)
    currencies, cnb_date = fetch_currencies()
    stocks = fetch_stocks(tickers_config)

    return {
        "as_of": now_prague.isoformat(),
        "cnb_date": cnb_date or now_prague.strftime("%d.%m.%Y"),
        "audio_excluded": True,
        "currencies": currencies,
        "stocks": stocks,
    }


if __name__ == "__main__":
    from config import load_settings

    logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
    cfg = load_settings()
    snap = fetch_market_snapshot(cfg["market_tickers"])
    print("Měny:", snap["currencies"])
    print("Akcie:", snap["stocks"])
