"""End-to-end analysis of one building package. `run()` is a generator of progress events
(streamed to the browser via SSE); the final result is cached to data/results/<id>.json."""
from __future__ import annotations

import json
import re
import time
from datetime import datetime
from pathlib import Path

from app import climate as climate_mod
from app import docs, fannie, report, risk_model, score, vision
from config import PACKAGES_DIR, RESULTS_DIR, TEXT_MODEL, VISION_MODEL


def package_dir(bid: str) -> Path:
    return PACKAGES_DIR / bid


def load_meta(bid: str) -> dict:
    p = package_dir(bid) / "building.json"
    meta = json.loads(p.read_text()) if p.exists() else {}
    meta.setdefault("id", bid)
    meta.setdefault("short", bid.replace("-", " ").title())
    meta.setdefault("name", meta["short"])
    return meta


def result_path(bid: str) -> Path:
    return RESULTS_DIR / f"{bid}.json"


def index_path(bid: str) -> Path:
    return RESULTS_DIR / f"{bid}.index.json"


TOPICS = [  # first match wins; one flag kept per topic
    ("special_assessment", r"special assessment"),
    ("litigation", r"litigat|lawsuit|legal|court|trial"),
    ("nonrenewal", r"non-?renew|surplus|cancel|coverage condition|conditioned"),
    ("premium", r"premium"),
    ("study_age", r"study.*(overdue|outdated|old)|overdue"),
    ("reserves", r"reserve|fund"),
    ("structural", r"structur|spall|rebar|concrete|water intrusion|moisture|flashing|envelope|deteriorat"),
    ("repair_cost", r"repair cost|remediation|restoration cost|\$[\d.,]+ ?(million|m)\b"),
    ("roof", r"roof"),
    ("deferred", r"defer"),
]


def _topic(f: dict) -> str:
    for text in (f["title"].lower(), f"{f['title']} {f['detail']}".lower()):  # title is the strongest signal
        t = next((t for t, rx in TOPICS if re.search(rx, text)), None)
        if t:
            return t
    return f["title"].lower()


def _sane(f: dict, facts: dict) -> bool:
    """Drop flags contradicted by verified facts (LLMs sometimes flag good news)."""
    text = f"{f['title']} {f['detail']}".lower()
    pf = (facts.get("percent_funded") or {})
    pf = pf.get("value") if pf.get("verified") else None
    if "overfund" in text or "exceed" in text and "recommend" in text:
        return False
    if pf is not None and pf >= 70 and re.search(r"underfund|insufficient reserve|low reserve", text):
        return False
    return True


def _dedupe_flags(flags: list[dict], facts: dict) -> list[dict]:
    sev = {"high": 0, "medium": 1, "low": 2}
    out, seen = [], set()
    for f in sorted(flags, key=lambda f: (not f["verified"], sev.get(f["severity"], 1))):
        if not _sane(f, facts):
            continue
        t = _topic(f)
        if t in seen:
            continue
        seen.add(t)
        out.append(f)
    return out


def run(bid: str):
    t0 = time.time()
    meta = load_meta(bid)
    folder = package_dir(bid)
    pdfs = sorted(folder.glob("*.pdf"))
    ev = lambda step, status, msg, **kw: {"step": step, "status": status, "message": msg, **kw}  # noqa: E731

    # 1. Read + extract each document
    yield ev("read", "running", f"Reading {len(pdfs)} documents")
    extractions, pages_by_doc = [], {}
    for i, pdf in enumerate(pdfs, 1):
        pages_by_doc[pdf.name] = docs.read_pdf(pdf)
        yield ev("extract", "running", f"AI extracting facts from {pdf.name} ({i}/{len(pdfs)})", progress=i / len(pdfs))
        ex = docs.extract_document(pdf)
        extractions.append(ex)
        nv = sum(f["verified"] for f in ex["facts"].values())
        yield ev("extract", "doc-done", f"{pdf.name}: {len(ex['facts'])} facts, {nv} citation-verified", progress=i / len(pdfs))
    yield ev("extract", "done", "Extraction complete")

    # 2. Verify + merge
    facts = docs.merge(extractions)
    flags = _dedupe_flags([f for ex in extractions for f in ex["red_flags"]], facts)
    all_facts = [f for ex in extractions for f in ex["facts"].values()]
    verification = {
        "facts_total": len(all_facts), "facts_verified": sum(f["verified"] for f in all_facts),
        "flags_total": len(flags), "flags_verified": sum(f["verified"] for f in flags),
    }
    yield ev("verify", "done", f"Citations verified: {verification['facts_verified']}/{verification['facts_total']} facts, "
                               f"{verification['flags_verified']}/{verification['flags_total']} red flags")

    # 3. Photos
    photos = vision.photos_in(folder)
    vis = None
    if photos:
        res = []
        for i, ph in enumerate(photos, 1):
            yield ev("vision", "running", f"Vision model inspecting {ph.name} ({i}/{len(photos)})", progress=i / len(photos))
            try:
                res.append(vision.analyze_photo(ph))
            except Exception as e:  # noqa: BLE001
                res.append({"photo": ph.name, "error": str(e), "roof_condition": None, "facade_condition": None, "observations": []})
        ap = folder / "photos" / "attribution.json"
        credits = json.loads(ap.read_text()) if ap.exists() else {}
        for r_ in res:
            if r_["photo"] in credits:
                r_["credit"] = credits[r_["photo"]]
        vis = vision.aggregate(res)
        yield ev("vision", "done", f"Inspected {len(photos)} photos")
    else:
        yield ev("vision", "done", "No photos supplied - using neutral condition defaults")

    # 4. Climate + model
    clim = climate_mod.profile(meta)
    feats, prov = risk_model.facts_to_features(facts, vis, clim, meta.get("state"), meta.get("coastal"))
    sa = risk_model.predict(feats)
    sa["sensitivity_pct_funded"] = risk_model.predict_sensitivity(feats, "pct_funded", [10, 20, 30, 40, 50, 60, 70, 80, 90, 100])
    yield ev("forecast", "done", f"Special assessment probability (3 yrs): {sa['probability']:.0%}")

    # 5. Rules + score
    fan = fannie.check(facts)
    sa_disc = bool((facts.get("special_assessment_discussed") or {}).get("verified") and facts["special_assessment_discussed"]["value"])
    sc = score.compute(feats, sa["probability"], sa_disc)
    yield ev("score", "done", f"Building Health Score: {sc['overall']} ({sc['band']})")

    # 6. Summary + Q&A index
    yield ev("summary", "running", "Writing executive summary")
    summary = report.executive_summary(meta["name"], facts, flags, sa, sc, fannie.summary(fan))
    try:
        idx = report.build_index(pages_by_doc)
        index_path(bid).write_text(json.dumps(idx))
    except Exception:  # noqa: BLE001  (Q&A is optional)
        pass

    result = {
        "id": bid, "name": meta["name"], "short": meta["short"], "address": meta.get("address", ""),
        "state": meta.get("state"), "analyzed_at": datetime.now().isoformat(timespec="seconds"),
        "models": {"text": TEXT_MODEL, "vision": VISION_MODEL if photos else None},
        "documents": [{"doc": e["doc"], "document_type": e["document_type"], "pages": e["pages"],
                       "facts": len(e["facts"]), "verified": sum(f["verified"] for f in e["facts"].values())} for e in extractions],
        "facts": facts, "red_flags": flags, "verification": verification,
        "vision": vis, "climate": clim, "features": feats, "provenance": prov,
        "special_assessment": sa, "fannie": {"results": fan, "summary": fannie.summary(fan)},
        "score": sc, "summary": summary, "elapsed_s": round(time.time() - t0, 1),
    }
    result_path(bid).write_text(json.dumps(result, indent=2, default=str))
    yield ev("complete", "done", f"Analysis complete in {result['elapsed_s']}s", result_id=bid)


def run_to_completion(bid: str, verbose: bool = True) -> dict:
    for e in run(bid):
        if verbose:
            print(f"[{e['step']}] {e['message']}")
    return json.loads(result_path(bid).read_text())


if __name__ == "__main__":
    import sys
    ids = sys.argv[1:] or [p.name for p in PACKAGES_DIR.iterdir() if p.is_dir()]
    for b in ids:
        r = run_to_completion(b)
        print(f"==> {b}: score {r['score']['overall']} ({r['score']['band']}), "
              f"P(SA)={r['special_assessment']['probability']:.0%}, Fannie: {r['fannie']['summary']}\n")
