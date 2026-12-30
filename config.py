"""Central configuration. Every value can be overridden with an environment variable."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
PACKAGES_DIR = DATA_DIR / "packages"      # one folder per building: PDFs + photos
RESULTS_DIR = DATA_DIR / "results"        # cached analysis JSON (powers demo mode)
MODEL_DIR = DATA_DIR / "model"
PORTFOLIO_CSV = DATA_DIR / "portfolio.csv"
WEB_DIR = ROOT / "web"

# LLM backend: "ollama" (local models, default) or "gemini" (Google Gemini API; prompts leave the machine).
LLM_BACKEND = os.getenv("BHS_LLM_BACKEND", "ollama").strip().lower()
if LLM_BACKEND not in ("ollama", "gemini"):
    raise RuntimeError(f"BHS_LLM_BACKEND must be 'ollama' or 'gemini', got {LLM_BACKEND!r}")

# Local models via Ollama. Ollama stays on localhost; only the app is exposed to the LAN.
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434")

# Gemini API. The key comes from the environment only (never commit it).
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_URL = os.getenv("GEMINI_URL", "https://generativelanguage.googleapis.com/v1beta")

_DEFAULTS = {
    "ollama": {"text": "qwen2.5:32b", "vision": "qwen2.5vl:7b", "embed": "nomic-embed-text"},
    "gemini": {"text": "gemini-flash-lite-latest", "vision": "gemini-flash-lite-latest", "embed": "gemini-embedding-001"},
}[LLM_BACKEND]
TEXT_MODEL = os.getenv("BHS_TEXT_MODEL", _DEFAULTS["text"])
VISION_MODEL = os.getenv("BHS_VISION_MODEL", _DEFAULTS["vision"])
EMBED_MODEL = os.getenv("BHS_EMBED_MODEL", _DEFAULTS["embed"])
LLM_TIMEOUT_S = float(os.getenv("BHS_LLM_TIMEOUT", "600"))

# Web app
HOST = os.getenv("BHS_HOST", "0.0.0.0")
PORT = int(os.getenv("BHS_PORT", "8000"))
# Shared passphrase for the LAN demo. Empty string disables the gate.
APP_PASSPHRASE = os.getenv("BHS_PASSPHRASE", "compass")

# Outgoing email for the lender-email assistant. Only "demo" exists: nothing is delivered to anyone; a simulated mail
# service records the email and a simulated lender replies. Real sending needs user accounts, a verified sending
# domain and a recipient allow-list first (see ARCHITECTURE.md), so any other value is refused at startup instead
# of quietly running with the demo's allow-all recipient policy.
MAIL_MODE = os.getenv("BHS_MAIL_MODE", "demo").strip().lower()
if MAIL_MODE != "demo":
    raise RuntimeError(f"BHS_MAIL_MODE must be 'demo' (real sending is not built yet), got {MAIL_MODE!r}")
MAIL_HOLD_S = min(300.0, max(0.0, float(os.getenv("BHS_MAIL_HOLD_S", "10"))))              # undo window after Send
MAIL_DEMO_REPLY_S = min(600.0, max(0.0, float(os.getenv("BHS_MAIL_DEMO_REPLY_S", "8"))))   # simulated lender's delay

# Business rules
FANNIE_15PCT_EFFECTIVE = "2027-01-04"
SA_THRESHOLD_PER_UNIT = 5_000  # "special assessment > $5k/unit within 3 years"

for d in (PACKAGES_DIR, RESULTS_DIR, MODEL_DIR):
    d.mkdir(parents=True, exist_ok=True)
