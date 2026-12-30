"""Create a signed embed link for a partner.

  python scripts/embed_link.py acme-realty --base https://building-health.example.com --days 30 [--view property]

Needs BHS_EMBED_SECRET (and BHS_EMBED_ORIGINS on the server). Put the printed URL in the host page's iframe src.
"""
import argparse
import sys
from pathlib import Path
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import embed  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("partner", help="lowercase partner name, e.g. acme-realty")
ap.add_argument("--base", default="http://localhost:8000")
ap.add_argument("--days", type=int, default=30)
ap.add_argument("--view", choices=["home", "property", "condo", "financing"])
a = ap.parse_args()
try:
    q = {"token": embed.issue_token(a.partner, a.days)}
except ValueError as e:
    sys.exit(f"error: {e}")
if a.view:
    q["view"] = a.view
print(f"{a.base.rstrip('/')}/embed?{urlencode(q)}")
