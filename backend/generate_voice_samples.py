"""Vygeneruje skutečné MP3 ukázky pro všechny 4 hlasy (edge-tts)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import edge_tts

from config import FRONTEND_DIR, VOICE_ORDER, VOICE_PRESETS

SAMPLE_TEXTS: dict[str, str] = {
    "antonin": (
        "Dobré ráno, tady je váš Přehled HN. Posloucháte svižný hlas Antonín, začínáme hlavními zprávami z nemovitostí a byznysu."
    ),
    "antonin_hlubsi": (
        "Dobré ráno, tady je Přehled HN. Posloucháte hlubší zpravodajský hlas Antonín pro klidný ranní přehled ekonomiky."
    ),
    "vlasta": (
        "Dobré ráno, tady je váš Přehled HN. Posloucháte svižný hlas Vlasta, podíváme se na hypotéky, ceny bytů i dnešní byznys."
    ),
    "vlasta_klidna": (
        "Dobré ráno, tady je Přehled HN. Posloucháte klidnější rozhlasový hlas Vlasta pro příjemný ranní poslech."
    ),
}


async def generate_samples(force: bool = False) -> None:
    assets_dir: Path = FRONTEND_DIR / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)

    for preset_id in VOICE_ORDER:
        preset = VOICE_PRESETS[preset_id]
        out_path = assets_dir / preset["sample_file"]
        if out_path.exists() and out_path.stat().st_size > 4000 and not force:
            print(f"Ukázka už existuje: {out_path.name}")
            continue
        comm = edge_tts.Communicate(
            text=SAMPLE_TEXTS[preset_id],
            voice=preset["voice"],
            rate=preset["rate"],
            pitch=preset["pitch"],
        )
        await comm.save(str(out_path))
        size_kb = round(out_path.stat().st_size / 1024.0, 1)
        print(f"Vygenerována ukázka: {out_path.name} ({size_kb} KB, {preset['voice']}, rate={preset['rate']}, pitch={preset['pitch']})")


if __name__ == "__main__":
    import sys

    asyncio.run(generate_samples(force="--force" in sys.argv))
