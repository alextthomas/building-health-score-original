"""Minimal LLM client.

Two backends, chosen with BHS_LLM_BACKEND:
- "ollama" (default): local models; nothing leaves this machine.
- "gemini": Google Gemini API; prompts, document text and photos are sent to Google.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import re
import time
from pathlib import Path

import httpx

from config import (EMBED_MODEL, GEMINI_API_KEY, GEMINI_URL, LLM_BACKEND, LLM_TIMEOUT_S, OLLAMA_URL,
                    TEXT_MODEL, VISION_MODEL)

# 32B @ Q4 on a 24 GB card: keep context at 8k so weights + KV cache fit in VRAM.
TEXT_OPTIONS = {"temperature": 0.1, "num_ctx": 8192}

GEMINI = LLM_BACKEND == "gemini"
EMBED_ID = f"{LLM_BACKEND}:{EMBED_MODEL}"   # stored with each Q&A index so stale vectors are detected
_EMBED_BATCH = 100                           # Gemini batchEmbedContents limit per request
_RATE_LIMIT_RETRIES = 4


class LLMUnavailable(RuntimeError):
    pass


# ---------------------------------------------------------------- availability

_avail_cache: tuple[float, dict] | None = None


def available() -> dict:
    """Return {'ok': bool, 'models': [...]} without raising."""
    global _avail_cache
    if GEMINI:
        # /api/status is polled by the UI; don't hit Google on every poll.
        if _avail_cache and time.time() - _avail_cache[0] < 60:
            return _avail_cache[1]
        res = _gemini_available()
        _avail_cache = (time.time(), res)
        return res
    try:
        r = httpx.get(f"{OLLAMA_URL}/api/tags", timeout=3)
        r.raise_for_status()
        names = [m["name"] for m in r.json().get("models", [])]
        return {"ok": True, "models": names}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e), "models": []}


def _gemini_available() -> dict:
    if not GEMINI_API_KEY:
        return {"ok": False, "error": "GEMINI_API_KEY is not set", "models": []}
    try:
        r = httpx.get(f"{GEMINI_URL}/models", headers=_gemini_headers(), params={"pageSize": 1000}, timeout=5)
        r.raise_for_status()
        listed = {m["name"].removeprefix("models/") for m in r.json().get("models", [])}
        wanted = sorted({TEXT_MODEL, VISION_MODEL, EMBED_MODEL})
        missing = [m for m in wanted if m not in listed]
        if missing:
            return {"ok": False, "error": f"model(s) not available for this key: {missing}", "models": []}
        return {"ok": True, "models": wanted}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": _safe_err(e), "models": []}


# ---------------------------------------------------------------- helpers

def _parse_json(text: str) -> dict:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, re.S)
        if m:
            return json.loads(m.group(0))
        raise


def _safe_err(e: Exception) -> str:
    """Error text without the API key (httpx errors can include the request URL)."""
    s = str(e)
    return s.replace(GEMINI_API_KEY, "***") if GEMINI_API_KEY else s


def _post(path: str, payload: dict) -> dict:
    try:
        r = httpx.post(f"{OLLAMA_URL}{path}", json=payload, timeout=LLM_TIMEOUT_S)
        r.raise_for_status()
        return r.json()
    except httpx.HTTPError as e:
        raise LLMUnavailable(f"Ollama request failed: {e}") from e


def _gemini_headers() -> dict:
    return {"x-goog-api-key": GEMINI_API_KEY}   # header, not ?key=, so the key never shows in URLs/logs


def _retry_delay(r: httpx.Response, attempt: int) -> float:
    """Seconds to wait after a 429/503, from Google's RetryInfo when present."""
    try:
        for d in r.json().get("error", {}).get("details", []):
            if d.get("@type", "").endswith("RetryInfo"):
                return min(float(str(d.get("retryDelay", "0s")).rstrip("s")) + 1, 65)
    except Exception:  # noqa: BLE001
        pass
    return min(5 * 2 ** attempt, 60)


def _gemini_post(path: str, payload: dict) -> dict:
    if not GEMINI_API_KEY:
        raise LLMUnavailable("GEMINI_API_KEY is not set")
    for attempt in range(_RATE_LIMIT_RETRIES + 1):
        try:
            r = httpx.post(f"{GEMINI_URL}/{path}", headers=_gemini_headers(), json=payload, timeout=LLM_TIMEOUT_S)
        except httpx.HTTPError as e:
            raise LLMUnavailable(f"Gemini request failed: {_safe_err(e)}") from e
        if r.status_code in (429, 503) and attempt < _RATE_LIMIT_RETRIES:
            time.sleep(_retry_delay(r, attempt))   # free tier: per-minute limits are low
            continue
        if r.status_code >= 400:
            try:
                msg = r.json().get("error", {}).get("message", r.text)
            except Exception:  # noqa: BLE001
                msg = r.text
            raise LLMUnavailable(f"Gemini error {r.status_code}: {msg[:300]}")
        return r.json()
    raise LLMUnavailable("Gemini rate limit: retries exhausted")


def _gemini_generate(system: str, user: str, model: str, images: list[Path] | None, json_mode: bool) -> str:
    parts: list[dict] = [{"text": user}]
    for p in images or []:
        mime = mimetypes.guess_type(str(p))[0] or "image/jpeg"
        parts.append({"inline_data": {"mime_type": mime, "data": base64.b64encode(Path(p).read_bytes()).decode()}})
    cfg: dict = {"temperature": 0.1}
    if json_mode:
        cfg["responseMimeType"] = "application/json"
    out = _gemini_post(f"models/{model}:generateContent", {
        "system_instruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": cfg,
    })
    try:
        cand = out["candidates"][0]
        return "".join(p.get("text", "") for p in cand["content"]["parts"]).strip()
    except (KeyError, IndexError) as e:
        reason = (out.get("promptFeedback") or {}).get("blockReason") or \
                 (out.get("candidates") or [{}])[0].get("finishReason", "no candidates")
        raise LLMUnavailable(f"Gemini returned no text ({reason})") from e


# ---------------------------------------------------------------- public API

def chat_json(system: str, user: str, model: str = TEXT_MODEL, images: list[Path] | None = None,
              retries: int = 2) -> dict:
    """Chat call that must return a JSON object (JSON mode on both backends)."""
    last: Exception | None = None
    if GEMINI:
        for _ in range(retries + 1):
            try:
                return _parse_json(_gemini_generate(system, user, model, images, json_mode=True))
            except json.JSONDecodeError as e:
                last = e
        raise LLMUnavailable(f"Model did not return valid JSON: {last}")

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
    for _ in range(retries + 1):
        out = _post("/api/chat", payload)
        try:
            return _parse_json(out["message"]["content"])
        except (json.JSONDecodeError, KeyError) as e:
            last = e
    raise LLMUnavailable(f"Model did not return valid JSON: {last}")


def chat_text(system: str, user: str, model: str = TEXT_MODEL) -> str:
    if GEMINI:
        return _gemini_generate(system, user, model, None, json_mode=False)
    out = _post("/api/chat", {
        "model": model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "stream": False, "options": TEXT_OPTIONS, "keep_alive": "30m",
    })
    return out["message"]["content"].strip()


def embed(texts: list[str]) -> list[list[float]]:
    if GEMINI:
        vecs: list[list[float]] = []
        for i in range(0, len(texts), _EMBED_BATCH):
            batch = texts[i:i + _EMBED_BATCH]
            out = _gemini_post(f"models/{EMBED_MODEL}:batchEmbedContents", {"requests": [
                {"model": f"models/{EMBED_MODEL}", "content": {"parts": [{"text": t}]}} for t in batch]})
            vecs.extend(e["values"] for e in out["embeddings"])
        return vecs
    out = _post("/api/embed", {"model": EMBED_MODEL, "input": texts})
    return out["embeddings"]


def vision_json(system: str, user: str, image: Path) -> dict:
    return chat_json(system, user, model=VISION_MODEL, images=[image])


# ---------------------------------------------------------------- tool calling (Gemini)

def _gemini_schema(s: dict) -> dict:
    """JSON-schema subset Gemini accepts: string-only enums, objects must list properties."""
    out = {k: v for k, v in s.items() if k in ("type", "description", "enum", "required", "items")}
    if "enum" in out and not all(isinstance(e, str) for e in out["enum"]):
        out.pop("enum")
    if "properties" in s:
        out["properties"] = {k: _gemini_schema(v) for k, v in s["properties"].items()}
    if "items" in out:
        out["items"] = _gemini_schema(out["items"])
    return out


def tool_chat(system: str, history: list[dict], tools: list[dict], run_tool, model: str = TEXT_MODEL,
              max_steps: int = 6) -> tuple[str, list[dict]]:
    """One assistant turn with function calling (Gemini backend only).

    history: [{"role": "user"|"assistant", "text": str}, ...] ending with the user's message.
    tools:   [{"name", "description", "parameters": <JSON schema object>}]
    run_tool(name, args) -> dict is called for every function call the model makes.
    Returns (reply_text, [{"name", "args"}] of the tools used this turn).

    Only plain text is kept between turns; tool calls and results live inside one turn (Gemini needs
    its own function-call parts, including thought signatures, echoed back exactly within the turn).
    """
    if not GEMINI:
        raise LLMUnavailable("The assistant needs the Gemini backend (BHS_LLM_BACKEND=gemini).")
    contents = [{"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["text"]}]}
                for m in history]
    decls = [{"name": t["name"], "description": t["description"], "parameters": _gemini_schema(t["parameters"])}
             for t in tools]
    used: list[dict] = []
    for _ in range(max_steps):
        out = _gemini_post(f"models/{model}:generateContent", {
            "system_instruction": {"parts": [{"text": system}]},
            "contents": contents,
            "tools": [{"functionDeclarations": decls}],
            "generationConfig": {"temperature": 0.2},
        })
        try:
            content = out["candidates"][0]["content"]
        except (KeyError, IndexError) as e:
            reason = (out.get("promptFeedback") or {}).get("blockReason") or \
                     (out.get("candidates") or [{}])[0].get("finishReason", "no candidates")
            raise LLMUnavailable(f"Gemini returned no answer ({reason})") from e
        parts = content.get("parts") or []
        calls = [p["functionCall"] for p in parts if "functionCall" in p]
        if not calls:
            return "".join(p.get("text", "") for p in parts).strip(), used
        contents.append(content)  # echo the model turn back unchanged
        responses = []
        for c in calls:
            args = c.get("args") or {}
            used.append({"name": c["name"], "args": args})
            responses.append({"functionResponse": {"name": c["name"], "response": run_tool(c["name"], args)}})
        contents.append({"role": "user", "parts": responses})
    return "Sorry, I couldn't finish that. Please try rephrasing.", used
