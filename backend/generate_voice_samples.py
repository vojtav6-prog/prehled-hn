"""Vygeneruje krátké MP3 ukázky obou českých neurálních hlasů (Antonín a Vlasta) pro Nastavení PWA."""

from __future__ import annotations

import asyncio
from pathlib import Path

import edge_tts

from config import FRONTEND_DIR

SAMPLES = {
    "sample-antonin.mp3": (
        "cs-CZ-AntoninNeural",
        "Dobré ráno, tady je váš Přehled HN. Hlas Antonín vás provede ekonomikou, byznysem i dopady na vaše finance.",
    ),
    "sample-vlasta.mp3": (
        "cs-CZ-VlastaNeural",
        "Dobré ráno, tady je váš Přehled HN. Hlas Vlasta vás provede ekonomikou, byznysem i dopady na vaše finance.",
    ),
}


async def generate_samples() -> None:
    assets_dir: Path = FRONTEND_DIR / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)

    for filename, (voice, text) in SAMPLES.items():
        out_path = assets_dir / filename
        comm = edge_tts.Communicate(text=text, voice=voice)
        await comm.save(str(out_path))
        print(f"Vygenerována ukázka: {out_path}")


if __name__ == "__main__":
    asyncio.run(generate_samples())
