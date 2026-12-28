# Přehled HN – Ranní ekonomický a realitní briefing (100 % zdarma PWA)

Automatický ranní briefing doručovaný každé ráno v **7:00 českého času** (CET i CEST) s **nemovitostmi a stavebnictvím jako hlavním prvním tématem**, hloubkovou AI analýzou (5–6 minut plynulého poslechu bez zdlouhavých pauz) a **4 samostatnými MP3 hlasy** pro okamžité přepínání za běhu i při zamčeném displeji telefonu (Media Session API).

---

## Jak architektura funguje (0 Kč provoz)

| Část | Řešení | Cena |
| --- | --- | --- |
| **Sběr zpráv bez blokací** | Čisté RSS kanály s prioritou pro nemovitosti, hypotéky, development a územní plánování + `hn.cz` přes Google News, ČTK, E15, Kurzy.cz, Seznam Zprávy | Zdarma |
| **Kurzy měn a burza** | Oficiální denní kurzovní lístek ČNB + `yfinance` (Pražská burza) – **pouze vizuálně / nečte se** | Zdarma |
| **Analytický scénář** | Google **Gemini API (Free Tier)** – nemovitosti jako 1. hlavní sekce, celkem 5–6 minut hloubkového komentáře | Zdarma |
| **4 hlasy za běhu (MP3)** | **`edge-tts`** + zkrácení pauz přes `ffmpeg` – každé ráno se vygenerují všechny 4 MP3 (`antonin`, `antonin_hlubsi`, `vlasta`, `vlasta_klidna`) | Zdarma |
| **Automatizace 7:00** | **GitHub Actions** | Zdarma |
| **Hosting mobilní PWA** | **GitHub Pages** | Zdarma |
| **Ranní push notifikace** | **`ntfy.sh`** + mobilní aplikace ntfy | Zdarma |

---

## 4 hlasy s instantním přepínáním během poslechu

- `antonin` – **Antonín (mužský, svižný)** (`cs-CZ-AntoninNeural`, `rate="+8%"`)
- `antonin_hlubsi` – **Antonín (hlubší, zpravodajský)** (`cs-CZ-AntoninNeural`, `rate="+5%"`, `pitch="-4Hz"`)
- `vlasta` – **Vlasta (ženský, svižný)** (`cs-CZ-VlastaNeural`, `rate="+8%"`)
- `vlasta_klidna` – **Vlasta (klidnější, rozhlasový)** (`cs-CZ-VlastaNeural`, `rate="+5%"`, `pitch="-3Hz"`)

Přepnutí hlasu přímo v mini-přehrávači nebo v Nastavení si zapamatuje přesnou sekundu i stav přehrávání a okamžitě pokračuje v novém hlasu.

---

## Nastavení na GitHubu (zdarma)

1. Získejte bezplatný klíč na [Google AI Studio – API Keys](https://aistudio.google.com/apikey).
2. V repozitáři přejděte do **Settings → Secrets and variables → Actions** a přidejte:
   - **`GEMINI_API_KEY`** – klíč z Google AI Studio.
   - **`NTFY_TOPIC`** – vámi zvolený soukromý název kanálu na `ntfy.sh`.
3. V **Settings → Pages** nastavte *Source: **GitHub Actions***.
4. V záložce **Actions → Ranní Přehled HN & GitHub Pages Deploy → Run workflow** spusťte čerstvé vydání.
