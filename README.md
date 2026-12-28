# Přehled HN – Ranní ekonomický a byznysový briefing (100 % zdarma PWA)

Automatický ranní ekonomický briefing doručovaný každé ráno v **7:00 českého času** (CET i CEST) s hloubkovou AI analýzou (5–6 minut poslechu), vizuálním přehledem kurzů a Pražské burzy a skutečným **MP3 audiem** hrajícím na pozadí i při zamčeném displeji telefonu (Media Session API).

---

## Jak architektura funguje (0 Kč provoz)

| Část | Řešení | Cena |
| --- | --- | --- |
| **Sběr zpráv bez blokací** | Čisté RSS kanály (Google News pro `hn.cz`, ČTK Ekonomika, E15, Kurzy.cz, Seznam Zprávy) s rotací User-Agent, retry/backoff a přeskočením 403/Cloudflare | Zdarma |
| **Kurzy měn a burza** | Oficiální denní kurzovní lístek ČNB + `yfinance` (Pražská burza) – **zobrazeno pouze vizuálně, nečte se v audiu** | Zdarma |
| **Analytický scénář** | Google **Gemini API (Free Tier)** – hloubkový 5–6min scénář (co se stalo → kontext → dopad do budoucnosti) | Zdarma |
| **Český hlas (MP3)** | **`edge-tts`** (6 variant Microsoft neurálních hlasů `Antonín` / `Vlasta`) + časové značky kapitol | Zdarma |
| **Automatizace 7:00** | **GitHub Actions** | Zdarma |
| **Hosting mobilní PWA** | **GitHub Pages** | Zdarma |
| **Ranní push notifikace** | **`ntfy.sh`** + mobilní aplikace ntfy (Android/iOS) | Zdarma |

---

## Nastavení na GitHubu (zdarma)

1. Získejte bezplatný klíč na [Google AI Studio – API Keys](https://aistudio.google.com/apikey) (bez platební karty).
2. V repozitáři přejděte do **Settings → Secrets and variables → Actions → New repository secret** a přidejte:
   - **`GEMINI_API_KEY`** – váš klíč z Google AI Studio.
   - **`NTFY_TOPIC`** – vámi vymyšlený soukromý název kanálu (např. `prehled-hn-tajny-7492`).
3. V **Settings → Pages** vyberte *Source: **GitHub Actions***.
4. V záložce **Actions → Ranní Přehled HN & GitHub Pages Deploy → Run workflow** spusťte vygenerování čerstvého vydání.

### Instalace na Android telefon
1. Otevřete URL aplikace na GitHub Pages v mobilním Chrome a zvolte **Přidat na plochu**.
2. Nainstalujte zdarma aplikaci **ntfy** (Google Play / F-Droid) a přihlaste se k odběru svého `NTFY_TOPIC` pro ranní notifikaci v 7:00.

---

## Dostupné hlasy (`edge-tts`)

- **Antonín (mužský, standardní)** – `antonin_standard`
- **Antonín (hlubší, zpravodajský)** – `antonin_news` (`rate="-5%"`, `pitch="-4Hz"`)
- **Antonín (svižný)** – `antonin_fast` (`rate="+10%"`)
- **Vlasta (ženský, standardní)** – `vlasta_standard`
- **Vlasta (klidnější, rozhlasový)** – `vlasta_radio` (`rate="-5%"`, `pitch="-3Hz"`)
- **Vlasta (svižný)** – `vlasta_fast` (`rate="+10%"`)

V záložce **Nastavení** v aplikaci lze každou variantu vyzkoušet tlačítkem **▶ Ukázka**, přepnout vzhled (**Světlý / Tmavý / Podle systému**) a vyexportovat `settings.json` pro `config/settings.json` na GitHubu.

---

## Lokální spuštění na Windows

```powershell
cd "C:\Projekty\Přehled HN"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt

# Náhled PWA v prohlížeči:
python run_local_server.py
# -> http://127.0.0.1:8000

# Ruční vygenerování čerstvého vydání (vyžaduje .env s GEMINI_API_KEY):
Copy-Item .env.example .env
python backend\main.py --skip-notify
```
