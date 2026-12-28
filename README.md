# Přehled HN – Ranní ekonomický a realitní briefing (100 % zdarma PWA)

Automatický ranní briefing doručovaný každé ráno v **7:00 českého času** (CET i CEST) s procentuálními prioritami témat (výchozí hlavní téma **Nemovitosti a stavba**), 2 variantami hlasu **Antonín** s okamžitým přepínáním za běhu, **nativními Web Push notifikacemi** pro více telefonů v rodině a automatickým 5denním čištěním archivu.

---

## Architektura (0 Kč provoz)

| Část | Řešení | Cena |
| --- | --- | --- |
| **Sběr zpráv** | Čisté RSS kanály (nemovitosti, hypotéky, `hn.cz` přes Google News, ČTK, E15, Kurzy.cz, Seznam Zprávy) | Zdarma |
| **Kurzy měn a burza** | Denní kurzovní lístek ČNB + `yfinance` (Pražská burza) – **pouze vizuálně / nečte se** | Zdarma |
| **Analytický scénář** | Google **Gemini API (Free Tier)** – délka 5–6 min rozdělená podle procentuálních priorit témat | Zdarma |
| **Hlas Antonín (MP3)** | **`edge-tts`** – `antonin` (`+8%`) a `antonin_hlubsi` (`+5%`, `-4Hz`) s okamžitým přepínáním za běhu | Zdarma |
| **Nativní notifikace** | **Web Push (`pywebpush` + VAPID)** přímo z PWA pro více telefonů v rodině (`PUSH_SUBSCRIPTIONS`) | Zdarma |
| **Úklid archivu** | Automatické mazání archivních JSON i MP3 starších než **5 dní** | Zdarma |
| **Hosting & automat** | **GitHub Pages** + **GitHub Actions** (+ volitelný Breaking News workflow) | Zdarma |

---

## Jednorázové nastavení Web Push (VAPID klíče + rodina)

1. Vygenerujte si jednorázově vlastní VAPID klíče:
   ```powershell
   python backend/generate_vapid.py
   ```
2. V repozitáři otevřete **Settings → Secrets and variables → Actions → Secrets** a doplňte:
   - **`GEMINI_API_KEY`** – bezplatný klíč z [Google AI Studio](https://aistudio.google.com/apikey)
   - **`VAPID_PUBLIC_KEY`** – veřejný klíč z `generate_vapid.py`
   - **`VAPID_PRIVATE_KEY`** – privátní klíč z `generate_vapid.py`
   - **`PUSH_SUBSCRIPTIONS`** – JSON pole odběrů všech telefonů v rodině:
     ```json
     [
       { "endpoint": "...", "keys": { "p256dh": "...", "auth": "..." } },
       { "endpoint": "...", "keys": { "p256dh": "...", "auth": "..." } }
     ]
     ```
3. Každý člen rodiny otevře aplikaci v mobilu → **Nastavení → Povolit ranní notifikace** → **Zkopírovat PushSubscription** a pošle vám svůj objekt, který přidáte do pole `PUSH_SUBSCRIPTIONS`.

### Volitelné: Akutní Breaking News notifikace
V **Settings → Secrets and variables → Actions → Variables** přidejte proměnnou `ENABLE_BREAKING_ALERTS` s hodnotou `true`. Workflow `breaking-news.yml` pak v pracovní dny každé 2 hodiny kontroluje náhlé tržní šoky a mimořádná rozhodnutí ČNB a odešle urgentní Web Push notifikaci.
