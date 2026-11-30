"""Deterministic Fannie Mae condo project review checks (simplified for the PoC).

Sources: Fannie Mae Selling Guide B4-2.2 (full review), lender letters on 2026-2027 condo
changes (minimum reserve 10% -> 15% of budgeted assessment income effective 2027-01-04,
reserve study <= 3 yrs old by an independent professional, projects needing critical
repairs are ineligible until repairs are complete). Not legal advice; rules simplified.
"""
from __future__ import annotations

from datetime import date, datetime

from config import FANNIE_15PCT_EFFECTIVE


def _parse_date(s) -> date | None:
    if not s:
        return None
    for fmt in ("%B %d, %Y", "%b %d, %Y", "%Y-%m-%d", "%m/%d/%Y"):
        try:
            return datetime.strptime(str(s).strip(), fmt).date()
        except ValueError:
            continue
    return None


def _cite(facts: dict, *fields):
    for f in fields:
        if f in facts and facts[f].get("verified"):
            x = facts[f]
            return {"doc": x["doc"], "page": x["page"], "quote": x["quote"]}
    return None


def _v(facts, f):
    x = facts.get(f)
    return x["value"] if x and x.get("verified") else None


def check(facts: dict, as_of: date | None = None) -> list[dict]:
    as_of = as_of or date.today()
    out: list[dict] = []
    inc, rc, rec = _v(facts, "annual_assessment_income"), _v(facts, "annual_reserve_contribution"), _v(facts, "recommended_reserve_contribution")
    pct = (rc / inc * 100) if inc and rc is not None else None

    def add(rule, status, detail, cite=None, effective=None):
        out.append({"rule": rule, "status": status, "detail": detail, "citation": cite, "effective": effective})

    cite_budget = _cite(facts, "annual_reserve_contribution", "annual_assessment_income")
    if pct is None:
        add("Reserve contribution >= 10% of assessment income (current)", "unknown", "Budget figures not found.")
        add("Reserve contribution >= 15% of assessment income", "unknown", "Budget figures not found.", effective=FANNIE_15PCT_EFFECTIVE)
    else:
        add("Reserve contribution >= 10% of assessment income (current)", "pass" if pct >= 10 else "fail",
            f"Budget allocates {pct:.1f}% of assessment income to reserves.", cite_budget)
        add("Reserve contribution >= 15% of assessment income", "pass" if pct >= 15 else "fail",
            f"{pct:.1f}% vs. 15% minimum effective {FANNIE_15PCT_EFFECTIVE}.", cite_budget, FANNIE_15PCT_EFFECTIVE)

    if rec and rc is not None:
        # Only mandatory when the reserve study is used in lieu of the % minimum.
        st = "pass" if rc >= rec else ("review" if pct is not None and pct >= 15 else "fail")
        add("Budget includes reserve study's recommended contribution", st,
            f"Budgeted ${rc:,.0f} vs. recommended ${rec:,.0f} ({rc / rec:.0%})."
            + (" Meets the % minimum, so the study shortfall is a review item." if st == "review" else ""),
            _cite(facts, "recommended_reserve_contribution"))

    d = _parse_date(_v(facts, "reserve_study_date"))
    indep = _v(facts, "reserve_study_independent")
    if d:
        age = (as_of - d).days / 365.25
        ok = age <= 3 and indep is not False
        add("Reserve study <= 3 years old, by independent professional", "pass" if ok else "fail",
            f"Study dated {d:%b %d, %Y} ({age:.1f} yrs old){'' if indep is not False else '; independence not shown'}.",
            _cite(facts, "reserve_study_date"))
    else:
        add("Reserve study <= 3 years old, by independent professional", "unknown", "Reserve study date not found.")

    if _v(facts, "structural_concern"):
        add("No critical repairs outstanding", "fail",
            "Documented structural/building-envelope deficiencies requiring major repair; project ineligible until repairs complete.",
            _cite(facts, "structural_concern", "major_repair_cost"))
    else:
        add("No critical repairs outstanding", "pass", "No structural deficiencies documented in the package.")

    if _v(facts, "litigation"):
        add("Litigation review", "review", "Association is party to active litigation - lender must assess eligibility.", _cite(facts, "litigation"))
    if _v(facts, "special_assessment_discussed"):
        amt = _v(facts, "special_assessment_per_unit")
        add("Special assessment review", "review",
            f"Special assessment approved or under consideration{f' (${amt:,.0f}/unit)' if amt else ''}; lender must review purpose & funding.",
            _cite(facts, "special_assessment_discussed", "special_assessment_per_unit"))
    if _v(facts, "insurance_nonrenewal_or_surplus"):
        add("Master insurance adequacy", "review", "Non-renewal, conditional renewal, or surplus-lines placement documented.",
            _cite(facts, "insurance_nonrenewal_or_surplus"))
    return out


def summary(results: list[dict]) -> str:
    st = [r["status"] for r in results]
    if "fail" in st:
        return "Not eligible as submitted"
    if "review" in st or "unknown" in st:
        return "Eligible pending lender review"
    return "Meets checked requirements"
