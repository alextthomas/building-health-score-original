"""Dev helper: print a cached analysis for debugging.  uv run python -m scripts.inspect_result <id> [--all-facts]"""
import json
import sys

from app.pipeline import result_path

bid = sys.argv[1]
r = json.loads(result_path(bid).read_text())
print("=====", bid, "score", r["score"]["overall"], r["score"]["band"], "P(SA)", r["special_assessment"]["probability"])
print("features:", {k: round(v, 2) for k, v in r["features"].items()})
print("provenance non-doc:", {k: v for k, v in r["provenance"].items() if v != "documents"})
for k, v in r["facts"].items():
    print(f"  {k}: {str(v['value'])[:70]} | {v['doc']} p{v['page']} | verified={v['verified']}")
print("fannie:", [(x["rule"][:45], x["status"]) for x in r["fannie"]["results"]])
print("flags:", [(f["title"], f["severity"], f["verified"]) for f in r["red_flags"]])
print("summary:", r["summary"])
