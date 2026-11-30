"""Minimal Ollama client (local models only - nothing leaves this machine)."""
from __future__ import annotations

import base64
import json
import re
from pathlib import Path

import httpx

from config import EMBED_MODEL, LLM_TIMEOUT_S, OLLAMA_URL, TEXT_MODEL, VISION_MODEL

# 32B @ Q4 on a 24 GB card: keep context at 8k so weights + KV cache fit in VRAM.
TEXT_OPTIONS = {"temperature": 0.1, "num_ctx": 8192}


class LLMUnavailable(RuntimeError):
    pass


def available() -> dict:
    """Return {'ok': bool, 'models': [...]} without raising."""
    try:
        r = httpx.get(f"{OLLAMA_URL}/api/tags", timeout=3)
        r.raise_for_status()
        names = [m["name"] for m in r.json().get("models", [])]
        return {"ok": True, "models": names}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e), "models": []}


def _post(path: str, payload: dict) -> dict:
    try:
        r = httpx.post(f"{OLLAMA_URL}{path}", json=payload, timeout=LLM_TIMEOUT_S)
        r.raise_for_status()
        return r.json()
    except httpx.HTTPError as e:
        raise LLMUnavailable(f"Ollama request failed: {e}") from e


def _parse_json(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, re.S)
        if m:
            return json.loads(m.group(0))
        raise


def chat_json(system: str, user: str, model: str = TEXT_MODEL, images: list[Path] | None = None,
              retries: int = 2) -> dict:
    """Chat call that must return a JSON object (Ollama JSON mode)."""
    msg: dict = {"role": "user", "content": user}
    if images:
        msg["images"] = [base64.b64encode(Path(p).read_bytes()).decode() for p in images]
    payload = {
        "model": model,
        "messages": [{"role": "system", "content": system}, msg],
        "format": "json",
        "stream": False,
        "options": TEXT_OPTIONS if model == TEXT_MODEL else {"temperature": 0.1, "num_ctx": 4096},
        "keep_alive": "30m",
    }
    last: Exception | None = None
    for _ in range(retries + 1):
        out = _post("/api/chat", payload)
        try:
            return _parse_json(out["message"]["content"])
        except (json.JSONDecodeError, KeyError) as e:
            last = e
    raise LLMUnavailable(f"Model did not return valid JSON: {last}")


def chat_text(system: str, user: str, model: str = TEXT_MODEL) -> str:
    out = _post("/api/chat", {
        "model": model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "stream": False, "options": TEXT_OPTIONS, "keep_alive": "30m",
    })
    return out["message"]["content"].strip()


def embed(texts: list[str]) -> list[list[float]]:
    out = _post("/api/embed", {"model": EMBED_MODEL, "input": texts})
    return out["embeddings"]


def vision_json(system: str, user: str, image: Path) -> dict:
    return chat_json(system, user, model=VISION_MODEL, images=[image])
