"""Vygeneruje skutečné MP3 ukázky pro všech 6 variant českých neurálních hlasů (edge-tts)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import edge_tts

from config import FRONTEND_DIR, VOICE_PRESETS

SAMPLE_TEXTS: dict[str, str] = {
    "antonin_standard": (
        "Dobré ráno, tady je váš Přehled HN. Posloucháte hlas Antonín ve standardním podání pro váš ranní ekonomický briefing."
    ),
    "antonin_news": (
        "Dobré ráno, tady je Přehled HN. Posloucháte hlubší zpravodajský styl hlasu Antonín s klidnějším tempem."
    ),
    "antonin_fast": (
        "Dobré ráno, tady je Přehled HN. Posloucháte svižnější podání hlasu Antonín, ideální když ráno spěcháte."
    ),
    "vlasta_standard": (
        "Dobré ráno, tady je váš Přehled HN. Posloucháte hlas Vlasta ve standardním podání pro váš ranní přehled."
    ),
    "vlasta_radio": (
        "Dobré ráno, tady je Přehled HN. Posloucháte klidnější rozhlasový styl hlasu Vlasta pro příjemný ranní poslech."
    ),
    "vlasta_fast": (
        "Dobré ráno, tady je Přehled HN. Posloucháte svižnější podání hlasu Vlasta, abyste stihli všechny zprávy ještě rychleji."
    ),
}


async def generate_samples(force: bool = False) -> None:
    assets_dir: Path = FRONTEND_DIR / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)

    for preset_id, preset in VOICE_PRESETS.items():
        out_path = assets_dir / preset["sample_file"]
        if out_path.exists() and out_path.stat().st_size > 4000 and not force:
            print(f"Ukázka už existuje: {out_path.name}")
            continue
        text = SAMPLE_TEXTS[preset_id]
        comm = edge_tts.Communicate(
            text=text,
            voice=preset["voice"],
            rate=preset["rate"],
            pitch=preset["pitch"],
        )
        await comm.save(str(out_path))
        size_kb = round(out_path.stat().st_size / 1024.0, 1)
        print(f"Vygenerována ukázka: {out_path.name} ({size_kb} KB, {preset['voice']}, rate={preset['rate']}, pitch={preset['pitch']})")


if __name__ == "__main__":
    import sys

    force_flag = "--force" in sys.argv
    asyncio.run(generate_samples(force=force_flag))
