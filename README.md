# Přehled HN – Ranní ekonomický a byznysový briefing (100% zdarma PWA)

Automatický ranní ekonomický briefing doručovaný každé ráno v **7:00 českého času** (CET i CEST) s hloubkovou AI analýzou, přehledem kurzů a Pražské burzy a skutečným **MP3 audiem** hrajícím na pozadí i při zamčeném displeji telefonu (včetně ovládání na zamčené obrazovce přes Media Session API).

---

## Jak architektura funguje (0 Kč provoz)

| Část | Řešení | Cena |
| --- | --- | --- |
| **Sběr zpráv bez blokací** | Čisté RSS kanály (Google News pro `hn.cz`, ČTK Ekonomika, E15, Kurzy.cz, Seznam Zprávy) s rotací User-Agent, retry/backoff a přeskočením 403/Cloudflare | Zdarma |
| **Kurzy měn a burza** | Oficiální denní kurzovní lístek ČNB + `yfinance` (Pražská burza) – **zobrazeno pouze vizuálně, nečte se v audiu** | Zdarma |
| **Analytický scénář** | Google **Gemini API (Free Tier)** – strukturovaný JSON výstup (co se stalo → kontext → dopad do budoucnosti) | Zdarma |
| **Český hlas (MP3)** | **`edge-tts`** (Microsoft neurální hlasy `Antonín` / `Vlasta`) + časové značky kapitol | Zdarma |
| **Automatizace 7:00** | **GitHub Actions** | Zdarma |
| **Hosting mobilní PWA** | **GitHub Pages** (případně Cloudflare Pages) | Zdarma |
| **Ranní push notifikace** | **`ntfy.sh`** + mobilní aplikace ntfy (Android/iOS) | Zdarma |

---

## Nasazení na GitHub za 5 minut

### 1. Získejte bezplatný Gemini API klíč
1. Otevřete [Google AI Studio – API Keys](https://aistudio.google.com/apikey).
2. Přihlaste se Google účtem a klikněte na **Create API key** (Free Tier nevyžaduje platební kartu).

### 2. Nahrajte projekt na GitHub
Vytvořte nový **Public** repozitář (např. `prehled-hn`) a nahrajte do něj obsah složky `C:\Projekty\Přehled HN`:

```powershell
cd "C:\Projekty\Přehled HN"
git init
git branch -M main
git add .
git commit -m "feat: Přehled HN PWA a automatický ranní generátor"
git remote add origin https://github.com/VASE-JMENO/prehled-hn.git
git push -u origin main
```

### 3. Nastavte GitHub Secrets a Pages
1. V repozitáři otevřete **Settings → Secrets and variables → Actions → New repository secret** a přidejte:
   - **`GEMINI_API_KEY`** – váš klíč z Google AI Studio.
   - **`NTFY_TOPIC`** – vámi vymyšlený soukromý název kanálu (např. `prehled-hn-tajny-7492`).
2. Otevřete **Settings → Pages**:
   - Pod *Build and deployment → Source* vyberte **GitHub Actions**.
3. Otevřete záložku **Actions → Ranní Přehled HN & GitHub Pages Deploy → Run workflow** pro okamžité vygenerování prvního živého vydání a publikaci aplikace.

### 4. Instalace na Android telefon (jako nativní appka)
1. V mobilním Chrome otevřete URL vaší aplikace (`https://VASE-JMENO.github.io/prehled-hn/`).
2. Klepněte na ikonu stažení v horní liště aplikace (nebo menu Chrome → **Přidat na plochu**).
3. Pro ranní push notifikace v 7:00 si zdarma nainstalujte aplikaci **ntfy** (Google Play / F-Droid), klikněte na **+** a zadejte stejný název tématu jako v `NTFY_TOPIC`.

---

## Přizpůsobení v aplikaci a synchronizace s automatem

- V záložce **Nastavení** můžete kdykoliv:
  - Zapnout/vypnout jednotlivé sekce zvlášť pro **Text** a **Audio** (vypnuté audio sekce přehrávač okamžitě přeskakuje).
  - Přepnout hlas (`Antonín` / `Vlasta`) a poslechnout si krátkou ukázku.
  - Zvolit výchozí rychlost přehrávání (`0.8×` až `2.0×`) a délku briefingu (*Rychlý / Standardní / Hloubkový*).
- Chcete-li stejnou konfiguraci použít i pro ranní generování v GitHub Actions, klikněte na **Stáhnout settings.json** a soubor nahraďte v repozitáři na cestě `config/settings.json`.

---

## Lokální spuštění na Windows

```powershell
cd "C:\Projekty\Přehled HN"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt

# 1) Náhled mobilní PWA v prohlížeči (včetně ukázkového vydání):
python run_local_server.py
# -> Otevřete http://127.0.0.1:8000

# 2) Ruční vygenerování čerstvého vydání lokálně (vyžaduje .env s GEMINI_API_KEY):
Copy-Item .env.example .env
python backend\main.py --skip-notify
```
