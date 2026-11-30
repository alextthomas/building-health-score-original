"""Regenerate only the executive summaries from cached results (no re-extraction).
uv run python -m scripts.resummarize [ids...]"""
import json
import sys

from app import report
from app.pipeline import result_path
from config import PACKAGES_DIR

ids = sys.argv[1:] or [p.name for p in PACKAGES_DIR.iterdir() if p.is_dir()]
for bid in ids:
    p = result_path(bid)
    if not p.exists():
        continue
    r = json.loads(p.read_text())
    r["summary"] = report.executive_summary(r["name"], r["facts"], r["red_flags"], r["special_assessment"], r["score"], r["fannie"]["summary"])
    p.write_text(json.dumps(r, indent=2, default=str))
    print(f"== {bid}\n{r['summary']}\n")
