"""Address -> property intelligence report. `lookup()` geocodes; `run()` yields SSE progress events."""
from __future__ import annotations

import json
import re
import time
from datetime import datetime
from pathlib import Path

from app.property import scoring, sources, summary
from config import DATA_DIR, TEXT_MODEL

RESULTS = DATA_DIR / "property_results"
RESULTS.mkdir(parents=True, exist_ok=True)


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:60]


def meta_path(pid: str) -> Path:
    return RESULTS / f"{pid}.meta.json"


def result_path(pid: str) -> Path:
    return RESULTS / f"{pid}.json"


def lookup(address: str) -> dict | None:
    g = sources.geocode(address)
    if g["status"] != "ok":
        return None
    d = g["data"]
    pid = slug(d["matched_address"])
    meta_path(pid).write_text(json.dumps({"id": pid, "input": address, "geocode": g}, indent=1), encoding="utf-8")
    return {"id": pid, "matched_address": d["matched_address"]}


def run(pid: str):
    t0 = time.time()
    meta = json.loads(meta_path(pid).read_text(encoding="utf-8"))
    g = meta["geocode"]
    d = g["data"]
    lat, lon = d["lat"], d["lon"]
    ev = lambda step, status, msg: {"step": step, "status": status, "message": msg}  # noqa: E731
    src = {"geocode": g}
    prior = json.loads(result_path(pid).read_text(encoding="utf-8"))["sources"] if result_path(pid).exists() else {}
    yield ev("geocode", "done", f"Located {d['matched_address']} (census tract {d['tract_geoid']})")

    def step(key, label, fn):
        yield ev(key, "running", f"Researching {label}...")
        res = fn()
        old = prior.get(key)
        if res["status"] != "ok" and old and old.get("status") == "ok":
            # a refresh must never make a report worse: keep the last good data and say so
            res = {**old, "note": (old.get("note") or "") + f" (kept from {old['retrieved_at'][:10]}; refresh failed)"}
        src[key] = res
        msg = f"{label}: {res['source']}" if res["status"] == "ok" else f"{label}: unavailable ({(res.get('note') or '')[:90]})"
        yield ev(key, "done" if res["status"] == "ok" else "warn", msg)

    yield from step("flood", "Flood zone", lambda: sources.flood_zone(lat, lon))
    yield from step("nri", "Natural hazard risk (18 perils)", lambda: sources.nri(lat, lon))
    yield from step("crime", "Reported crime", lambda: sources.crime(d["state"], d["city"], lat, lon))
    yield from step("schools", "Nearby public schools", lambda: sources.schools(lat, lon))
    yield from step("amenities", "Everyday amenities", lambda: sources.amenities(lat, lon))
    yield from step("environment", "Noise & environmental sources", lambda: sources.environment(lat, lon))
    yield from step("housing", "Housing context", lambda: sources.housing(d["tract_geoid"], d["county_geoid"]))

    ok = lambda k: src[k]["data"] if src[k]["status"] == "ok" else None  # noqa: E731
    sections = {
        "hazards": scoring.hazards(ok("nri"), ok("flood")),
        "safety": scoring.safety(ok("crime")),
        "schools": scoring.schools(ok("schools")),
        "convenience": scoring.convenience(ok("amenities")),
        "quiet": scoring.quiet(ok("environment")),
    }
    for k, v in sections.items():
        v["label"] = scoring.SECTIONS[k]
    implications = scoring.implications(ok("flood"), ok("nri"), ok("crime"), ok("environment"), ok("housing"))
    result = {
        "id": pid, "address": d["matched_address"], "lat": lat, "lon": lon, "city": d["city"], "state": d["state"],
        "tract": d["tract_geoid"], "county": d["county_name"], "analyzed_at": datetime.now().isoformat(timespec="seconds"),
        "sources": src, "sections": sections, "default_weights": scoring.DEFAULT_WEIGHTS,
        "fit": scoring.fit(sections), "implications": implications, "model": TEXT_MODEL,
    }
    yield ev("summary", "running", "Writing your buyer brief (local AI)...")
    try:
        result["brief"] = summary.brief(result)
    except Exception as e:  # noqa: BLE001  - report still useful without the AI brief
        result["brief"] = {"what_to_know": [], "questions": [], "error": str(e)[:200]}
    result["elapsed_s"] = round(time.time() - t0, 1)
    result_path(pid).write_text(json.dumps(result, indent=1, default=str), encoding="utf-8")
    yield ev("complete", "done", f"Report ready in {result['elapsed_s']}s")


def recent(limit: int = 12) -> list[dict]:
    out = []
    for p in sorted(RESULTS.glob("*.json"), key=lambda p: -p.stat().st_mtime):
        if p.name.endswith(".meta.json"):
            continue
        r = json.loads(p.read_text(encoding="utf-8"))
        out.append({"id": r["id"], "address": r["address"], "fit": r["fit"], "analyzed_at": r["analyzed_at"],
                    "flags": len([i for i in r["implications"] if i["severity"] == "high"])})
        if len(out) >= limit:
            break
    return out


if __name__ == "__main__":
    import sys
    for a in sys.argv[1:]:
        m = lookup(a)
        if not m:
            print("no match:", a)
            continue
        for e in run(m["id"]):
            print(f"[{e['step']}] {e['message']}")
        r = json.loads(result_path(m["id"]).read_text(encoding="utf-8"))
        print("==>", r["address"], "fit", r["fit"], {k: v["score"] for k, v in r["sections"].items()})
        print("    implications:", [i["title"] for i in r["implications"]])
        print("    brief:", json.dumps(r["brief"], indent=1)[:1500], "\n")
