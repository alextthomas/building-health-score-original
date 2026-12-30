r"""Try the iframe embed on your own machine.

Usage:  .\.venv\Scripts\python.exe scripts\embed_demo.py [--view property|condo|financing|home]

Starts the app on http://localhost:8001 and a pretend partner site on http://localhost:9000.
Open http://localhost:9000 to see the app inside the partner page.
The embed secret is random each run, so links from earlier runs stop working.
"""
import argparse
import os
import secrets
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOST_PORT = 9000
APP_PORT = 8001

ap = argparse.ArgumentParser()
ap.add_argument("--view", default="property", choices=["home", "property", "condo", "financing"])
args = ap.parse_args()

os.environ["BHS_EMBED_SECRET"] = secrets.token_hex(16)
os.environ["BHS_EMBED_ORIGINS"] = f"http://localhost:{HOST_PORT}"
os.environ["BHS_PORT"] = str(APP_PORT)
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

# Load .env and the local defaults the same way run_local.py does, without starting the server yet.
env_file = ROOT / ".env"
if env_file.exists():
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
os.environ.setdefault("BHS_PASSPHRASE", "")
os.environ.setdefault("BHS_HOST", "127.0.0.1")

from app import embed  # noqa: E402  (after the environment is set)

link = f"http://localhost:{APP_PORT}/embed?token={embed.issue_token('demo-partner', 1)}&view={args.view}"
page = (ROOT / "examples" / "embed-host.html").read_text(encoding="utf-8").replace("EMBED_URL_HERE", link)


class Host(BaseHTTPRequestHandler):
    def do_GET(self):
        body = page.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


threading.Thread(target=HTTPServer(("127.0.0.1", HOST_PORT), Host).serve_forever, daemon=True).start()
print(f"\nPartner page:  http://localhost:{HOST_PORT}\nEmbed link:    {link}\n")

import runpy  # noqa: E402

runpy.run_module("app.main", run_name="__main__")
