"""DEV ONLY: build analysis results from the building specs WITHOUT an LLM, so the UI can be
tested before Ollama is installed. Real runs (`uv run python -m app.pipeline`) overwrite these.
Quotes are taken from the generated PDFs and verified exactly like LLM output would be.

Run:  uv run python -m scripts.seed_from_specs
"""
from __future__ import annotations

import json
from datetime import datetime

from app import climate as climate_mod
from app import docs, fannie, risk_model, score
from app.pipeline import load_meta, result_path
from config import PACKAGES_DIR
from data_gen.buildings import BUILDINGS


def find(folder, needle):
    for pdf in sorted(folder.glob("*.pdf")):
        for i, page in enumerate(docs.read_pdf(pdf), 1):
            if docs.verify_quote(needle, page):
                return pdf.name, i
    return None, 0


def seed(b):
    folder = PACKAGES_DIR / b["id"]
    pf = round(b["reserve_balance"] / b["fully_funded_balance"] * 100)
    ins = b["insurance"]
    spec = {
        "year_built": (b["year_built"], f"constructed in {b['year_built']}"),
        "stories": (b["stories"], f"is a {b['stories']}-story residential condominium"),
        "units": (b["units"], f"containing {b['units']} units"),
        "annual_assessment_income": (b["assessment_income"], f"total annual assessment income of ${b['assessment_income']:,}"),
        "annual_reserve_contribution": (b["reserve_contribution"], f"The annual contribution to the replacement reserve fund is ${b['reserve_contribution']:,}"),
        "recommended_reserve_contribution": (b["recommended_contribution"], f"We recommend an annual reserve contribution of ${b['recommended_contribution']:,}"),
        "reserve_balance": (b["reserve_balance"], f"the reserve fund balance is ${b['reserve_balance']:,}"),
        "fully_funded_balance": (b["fully_funded_balance"], f"the fully funded balance is ${b['fully_funded_balance']:,}"),
        "percent_funded": (pf, f"resulting in a percent funded of {pf}%"),
        "reserve_study_date": (b["study_date"], f"Report date: {b['study_date']}"),
        "reserve_study_independent": (True, "an independent reserve specialist firm"),
        "insurance_premium_current": (ins["premium"], f"Annual premium ${ins['premium']:,}"),
        "insurance_premium_prior": (ins["prior_premium"], f"Expiring premium ${ins['prior_premium']:,}"),
    }
    if ins["nonrenewal"]:
        spec["insurance_nonrenewal_or_surplus"] = (True, ins["notes"][-1] if b["id"] != "sierra-ridge" else ins["notes"][0])
    if b["structural"]["concern"]:
        spec["structural_concern"] = (True, b["structural"]["findings"][0])
        spec["major_repair_cost"] = (b["components"][0][2], b["structural"]["findings"][-1])
    if b.get("litigation"):
        spec["litigation"] = (True, b["minutes"][0][1][0])
    sa_lines = [t for _, items in b["minutes"] for t in items if "special assessment" in t.lower() and "no special" not in t.lower()]
    if sa_lines:
        spec["special_assessment_discussed"] = (True, sa_lines[0])
        if "45,000" in sa_lines[0] or any("45,000" in s for s in sa_lines):
            spec["special_assessment_per_unit"] = (45_000, next(s for s in sa_lines if "45,000" in s))
    if "2023" in b["prior_sa"]:
        spec["prior_special_assessment_5y"] = (True, b["prior_sa"])
    deferred = [t for _, items in b["minutes"] for t in items if "deferred" in t.lower()]
    if deferred:
        spec["deferred_maintenance"] = ([d.split(" was deferred")[0].split(" has been deferred")[0].split(" deferred")[0] for d in deferred], deferred[0])

    facts = {}
    for k, (val, quote) in spec.items():
        doc, page = find(folder, quote)
        facts[k] = {"value": val, "doc": doc or "", "page": page, "quote": quote, "verified": bool(doc)}

    flags = []
    def flag(title, sev, detail, quote):
        doc, page = find(folder, quote)
        flags.append({"title": title, "severity": sev, "detail": detail, "doc": doc or "", "page": page, "quote": quote, "verified": bool(doc)})
    if pf < 40:
        flag("Severely underfunded reserves", "high", f"Reserves are only {pf}% funded.", f"resulting in a percent funded of {pf}%")
    if b["structural"]["concern"]:
        flag("Structural / envelope deficiency", "high", b["structural"]["findings"][0], b["structural"]["findings"][0])
    for s in sa_lines[:1]:
        flag("Special assessment", "high", s, s)
    if ins["nonrenewal"]:
        flag("Insurance non-renewal risk", "high", ins["notes"][-1], ins["notes"][-1])
    if b.get("litigation"):
        flag("Active construction-defect litigation", "medium", b["minutes"][0][1][0], b["minutes"][0][1][0])
    if b["reserve_contribution"] / b["recommended_contribution"] < 0.8:
        flag("Contribution below study recommendation", "medium",
             f"Budget funds {b['reserve_contribution'] / b['recommended_contribution']:.0%} of the recommended contribution.",
             f"We recommend an annual reserve contribution of ${b['recommended_contribution']:,}")

    meta = load_meta(b["id"])
    clim = climate_mod.profile(meta)
    feats, prov = risk_model.facts_to_features(facts, None, clim, meta.get("state"), meta.get("coastal"))
    sa = risk_model.predict(feats)
    sa["sensitivity_pct_funded"] = risk_model.predict_sensitivity(feats, "pct_funded", list(range(10, 101, 10)))
    fan = fannie.check(facts)
    sc = score.compute(feats, sa["probability"], "special_assessment_discussed" in facts)
    n = len(facts)
    result = {
        "id": b["id"], "name": meta["name"], "short": meta["short"], "address": meta["address"], "state": meta["state"],
        "analyzed_at": datetime.now().isoformat(timespec="seconds"),
        "models": {"text": "spec-seed (dev, no LLM)", "vision": None},
        "documents": [{"doc": p.name, "document_type": "seed", "pages": len(docs.read_pdf(p)), "facts": 0, "verified": 0} for p in sorted(folder.glob("*.pdf"))],
        "facts": facts, "red_flags": flags,
        "verification": {"facts_total": n, "facts_verified": sum(f["verified"] for f in facts.values()),
                         "flags_total": len(flags), "flags_verified": sum(f["verified"] for f in flags)},
        "vision": None, "climate": clim, "features": feats, "provenance": prov, "special_assessment": sa,
        "fannie": {"results": fan, "summary": fannie.summary(fan)}, "score": sc,
        "summary": "[DEV SEED - run the AI pipeline to generate the real executive summary.]", "elapsed_s": 0,
    }
    result_path(b["id"]).write_text(json.dumps(result, indent=2, default=str))
    unver = [k for k, f in facts.items() if not f["verified"]]
    print(f"{b['short']}: score {sc['overall']} ({sc['band']}), P(SA)={sa['probability']:.0%}, {fannie.summary(fan)}"
          + (f"  UNVERIFIED: {unver}" if unver else ""))


if __name__ == "__main__":
    for b in BUILDINGS:
        seed(b)
