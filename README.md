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

## Jednorázové nastavení automatických Web Push notifikací

1. Vygenerujte si jednorázově VAPID klíče:
   ```powershell
   python backend/generate_vapid.py
   ```
2. V repozitáři otevřete **Settings → Secrets and variables → Actions → Secrets** a doplňte:
   - **`GEMINI_API_KEY`** – bezplatný klíč z [Google AI Studio](https://aistudio.google.com/apikey)
   - **`VAPID_PUBLIC_KEY`** – veřejný klíč z `generate_vapid.py`
   - **`VAPID_PRIVATE_KEY`** – privátní klíč z `generate_vapid.py`
   - **`PUSH_REGISTRY_URL`** – URL vašeho Google Apps Script registru odběratelů
   - **`PUSH_REGISTRY_TOKEN`** – tajný čtecí token pro `GET ?token=...` v Google Apps Scriptu
   - *(Volitelně fallback `PUSH_SUBSCRIPTIONS` – není potřeba, pokud používáte registr)*
3. Vy i kdokoli z rodiny pak jen v mobilu otevřete aplikaci → **Nastavení → Povolit ranní notifikace** – telefon se automaticky zaregistruje do Google Sheetu a každé ráno v 7:00 dostane notifikaci. Neplatné nebo odinstalované odběry (HTTP 404/410) se z registru automaticky odhlásí.

### Volitelné: Akutní Breaking News notifikace
V **Settings → Secrets and variables → Actions → Variables** přidejte proměnnou `ENABLE_BREAKING_ALERTS` s hodnotou `true`. Workflow `breaking-news.yml` pak v pracovní dny každé 2 hodiny kontroluje náhlé tržní šoky a mimořádná rozhodnutí ČNB a odešle urgentní Web Push notifikaci.
