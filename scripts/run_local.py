r"""Run the app locally.

Usage:  .\.venv\Scripts\python.exe scripts\run_local.py
Opens on http://localhost:8000 with the passphrase disabled (localhost only).

Settings can go in a .env file in the project root (gitignored), for example:
    BHS_LLM_BACKEND=gemini
    GEMINI_API_KEY=your-key
Without .env, it uses local Ollama with small models sized for a 6 GB GPU.
Real environment variables win over .env values.
"""
import os
import runpy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

env_file = ROOT / ".env"
if env_file.exists():
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

os.environ.setdefault("BHS_PASSPHRASE", "")          # React UI has no login screen
os.environ.setdefault("BHS_HOST", "127.0.0.1")       # not exposed to the network
if os.environ.get("BHS_LLM_BACKEND", "ollama").lower() == "ollama":
    os.environ.setdefault("BHS_TEXT_MODEL", "qwen2.5:7b")
    os.environ.setdefault("BHS_VISION_MODEL", "qwen2.5vl:3b")

sys.path.insert(0, str(ROOT))
runpy.run_module("app.main", run_name="__main__")
