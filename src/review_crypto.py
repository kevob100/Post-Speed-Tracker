"""Password encryption for the private Review tab's data.

The repo and the GitHub Pages site are public, so a password screen alone would hide nothing:
the JSON behind it would still be one fetch away. Instead the review data is written only as
ciphertext (AES-256-GCM, key from the password via PBKDF2-SHA256), and the page decrypts it in
the browser with WebCrypto once the password is typed. Same format both ways:

  {"v": 1, "kdf": "pbkdf2-sha256", "iter": N, "salt": b64, "iv": b64, "ct": b64}

The password lives in the REVIEW_PASSWORD secret (CI) and the Keychain item
`pst-review-password` (Nick's Mac).
"""
from __future__ import annotations

import base64
import json
import os
import subprocess

ITERATIONS = 250_000


def password() -> str | None:
    pw = os.getenv("REVIEW_PASSWORD")
    if pw:
        return pw
    try:  # local runs on Nick's Mac
        return subprocess.run(["security", "find-generic-password", "-s", "pst-review-password", "-w"],
                              capture_output=True, text=True, check=True).stdout.strip() or None
    except Exception:
        return None


def _key(pw: str, salt: bytes, iterations: int) -> bytes:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    return PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations).derive(pw.encode())


def encrypt(obj, pw: str) -> dict:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    salt, iv = os.urandom(16), os.urandom(12)
    ct = AESGCM(_key(pw, salt, ITERATIONS)).encrypt(iv, json.dumps(obj, separators=(",", ":")).encode(), None)
    b = lambda x: base64.b64encode(x).decode()  # noqa: E731
    return {"v": 1, "kdf": "pbkdf2-sha256", "iter": ITERATIONS, "salt": b(salt), "iv": b(iv), "ct": b(ct)}


def decrypt(blob: dict, pw: str):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    d = lambda k: base64.b64decode(blob[k])  # noqa: E731
    return json.loads(AESGCM(_key(pw, d("salt"), blob["iter"])).decrypt(d("iv"), d("ct"), None))
