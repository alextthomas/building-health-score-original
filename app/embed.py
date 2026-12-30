"""Iframe embedding: signed partner links, an allowlist of host sites, and an embed-only session cookie.

How it works
  1. A host site is listed in BHS_EMBED_ORIGINS (e.g. "https://partner.example.com").
  2. We issue the partner a signed link:  /embed?token=<partner>.<expiry>.<signature>
  3. Loading that link in an iframe checks the token and sets an embed session cookie.
  4. Only pages served under /embed get a Content-Security-Policy that lets the listed origins frame them.
     Every other page keeps X-Frame-Options: DENY.
Embedding is off unless both BHS_EMBED_SECRET and BHS_EMBED_ORIGINS are set.
"""
from __future__ import annotations

import hashlib
import hmac
import re
import time

from config import EMBED_ORIGINS, EMBED_SECRET

PARTNER_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
ORIGIN_RE = re.compile(r"^https?://[A-Za-z0-9.-]+(:\d{1,5})?$")
SESSION_S = 8 * 3600
COOKIE = "bhs_embed"


def enabled() -> bool:
    return bool(EMBED_SECRET) and bool(EMBED_ORIGINS)


def _sig(msg: str) -> str:
    return hmac.new(EMBED_SECRET.encode(), msg.encode(), hashlib.sha256).hexdigest()[:40]


def issue_token(partner: str, days: int = 30, now: float | None = None) -> str:
    """Signed link token. Raises ValueError for a bad partner name or when embedding is not configured."""
    if not EMBED_SECRET:
        raise ValueError("BHS_EMBED_SECRET is not set")
    if not PARTNER_RE.match(partner):
        raise ValueError("partner must be lowercase letters, digits or dashes")
    exp = int((time.time() if now is None else now) + days * 86400)
    body = f"{partner}.{exp}"
    return f"{body}.{_sig(body)}"


def check_token(token: str, now: float | None = None) -> str | None:
    """Return the partner name for a valid, unexpired token, else None."""
    if not enabled():
        return None
    parts = (token or "").split(".")
    if len(parts) != 3 or not PARTNER_RE.match(parts[0]) or not parts[1].isdigit():
        return None
    if not hmac.compare_digest(parts[2], _sig(f"{parts[0]}.{parts[1]}")):
        return None
    if int(parts[1]) < (time.time() if now is None else now):
        return None
    return parts[0]


def session_value(partner: str, now: float | None = None) -> str:
    """Short-lived cookie value, so a leaked page URL stops working once the session ends."""
    exp = int((time.time() if now is None else now) + SESSION_S)
    body = f"{partner}.{exp}"
    return f"{body}.{_sig('s:' + body)}"


def check_session(value: str, now: float | None = None) -> str | None:
    if not enabled():
        return None
    parts = (value or "").split(".")
    if len(parts) != 3 or not PARTNER_RE.match(parts[0]) or not parts[1].isdigit():
        return None
    if not hmac.compare_digest(parts[2], _sig(f"s:{parts[0]}.{parts[1]}")):
        return None
    return parts[0] if int(parts[1]) >= (time.time() if now is None else now) else None


def frame_ancestors() -> str:
    return "frame-ancestors " + " ".join(EMBED_ORIGINS)
