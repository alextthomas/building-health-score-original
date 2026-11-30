"""Tiny JSON disk cache: keeps demos fast/offline-safe and respects public API rate limits."""
from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path

from config import DATA_DIR

CACHE_DIR = DATA_DIR / "property_cache"


def _path(source: str, key: str) -> Path:
    h = hashlib.sha256(key.encode()).hexdigest()[:24]
    return CACHE_DIR / source / f"{h}.json"


def get(source: str, key: str, ttl_s: float = 30 * 86400):
    p = _path(source, key)
    if not p.exists():
        return None
    obj = json.loads(p.read_text(encoding="utf-8"))
    if ttl_s is not None and time.time() - obj["t"] > ttl_s:
        return None
    return obj["v"]


def put(source: str, key: str, value) -> None:
    p = _path(source, key)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({"t": time.time(), "key": key, "v": value}), encoding="utf-8")
