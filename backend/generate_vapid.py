"""Jednorázový generátor VAPID klíčů pro nativní Web Push notifikace (pywebpush / py_vapid).

Spuštění:
    python backend/generate_vapid.py

Vygeneruje VAPID_PUBLIC_KEY a VAPID_PRIVATE_KEY ve formátu URL-safe Base64,
které stačí zkopírovat do GitHub Secrets (Settings -> Secrets and variables -> Actions).
"""

from __future__ import annotations

import base64

from cryptography.hazmat.primitives import serialization
from py_vapid import Vapid01


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def generate_vapid_keypair() -> tuple[str, str]:
    """Vrátí (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY) v URL-safe Base64 pro prohlížeč i pywebpush."""
    vapid = Vapid01()
    vapid.generate_keys()

    pub_bytes = vapid.public_key.public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    priv_int = vapid.private_key.private_numbers().private_value
    priv_bytes = priv_int.to_bytes(32, byteorder="big")

    return _b64url(pub_bytes), _b64url(priv_bytes)


def main() -> None:
    public_key, private_key = generate_vapid_keypair()
    print("=== Vygenerované VAPID klíče pro Přehled HN (Web Push) ===\n")
    print(f"VAPID_PUBLIC_KEY={public_key}")
    print(f"VAPID_PRIVATE_KEY={private_key}")
    print("\nPostup:")
    print("1. Oba klíče přidejte do GitHub Secrets (Settings -> Secrets and variables -> Actions).")
    print("2. Po dalším nasazení otevřete PWA v telefonu -> Nastavení -> 'Povolit ranní notifikace'.")
    print("3. Zkopírujte vygenerovaný JSON odběru do GitHub Secret PUSH_SUBSCRIPTIONS jako pole: [ {...}, {...} ]")


if __name__ == "__main__":
    main()
