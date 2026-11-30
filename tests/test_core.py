from datetime import date

import pytest

from app import climate, docs, fannie, risk_model, score


def fact(v, verified=True, doc="d.pdf", page=1, quote="quoted text here"):
    return {"value": v, "verified": verified, "doc": doc, "page": page, "quote": quote}


# ---------- citation verification ----------
PAGE = "As of the study date, the reserve fund balance is $1,240,000 and the fully funded balance is\n$4,000,000, resulting in a percent funded of 31%."


def test_verify_exact_and_whitespace():
    assert docs.verify_quote("the reserve fund balance is $1,240,000 and the fully funded balance is $4,000,000", PAGE)


def test_verify_case_insensitive():
    assert docs.verify_quote("RESULTING IN A PERCENT FUNDED OF 31%", PAGE)


def test_verify_rejects_hallucination():
    assert not docs.verify_quote("resulting in a percent funded of 85%, which is strong", PAGE)


def test_verify_rejects_tiny_quote():
    assert not docs.verify_quote("31%", PAGE)


def test_verify_tolerates_minor_diff():
    assert docs.verify_quote("the reserve fund balance is $1,240,000 and the fully-funded balance is $4,000,000", PAGE)


def test_verify_ignores_table_colons():
    page = "Annual premium\n$410,000\nExpiring premium\n$300,000"
    assert docs.verify_quote("Annual premium: $410,000", page)


def test_negation_guards_are_field_specific():
    sa = docs.NEGATIONS["special_assessment_discussed"]
    assert sa.search("The board confirmed that no special assessments are anticipated.")
    assert not sa.search("Motion carried to approve a special assessment of $45,000 per unit")
    # conditional non-renewal language must NOT be treated as a denial (no guard on that field)
    assert "insurance_nonrenewal_or_surplus" not in docs.NEGATIONS
    assert docs.NEGATIONS["structural_concern"].search("No structural deficiencies were observed during the visual assessment.")


def test_summary_citation_cleanup():
    from app.report import clean_citations
    s = clean_citations("Funding is 44% [02_reserve_study.pdf p.1]. Not eligible [doc]. Cost [01_budget.pdf p.1, 06_eng.pdf p.2].")
    assert "[doc]" not in s and "[02_reserve_study.pdf p.1]" in s and "[01_budget.pdf p.1] [06_eng.pdf p.2]" in s


# ---------- merge ----------
def test_merge_prefers_verified_and_authoritative():
    ex = [
        {"document_type": "board_minutes", "facts": {"percent_funded": fact(40.0, verified=True)}},
        {"document_type": "reserve_study", "facts": {"percent_funded": fact(31.0, verified=True)}},
        {"document_type": "budget", "facts": {"percent_funded": fact(99.0, verified=False)}},
    ]
    assert docs.merge(ex)["percent_funded"]["value"] == 31.0


def test_merge_boolean_true_wins_and_lists_union():
    ex = [
        {"document_type": "budget", "facts": {"litigation": fact(False), "deferred_maintenance": fact(["Elevators"])}},
        {"document_type": "board_minutes", "facts": {"litigation": fact(True), "deferred_maintenance": fact(["Elevators", "Paint"])}},
    ]
    m = docs.merge(ex)
    assert m["litigation"]["value"] is True
    assert m["deferred_maintenance"]["value"] == ["Elevators", "Paint"]


# ---------- Fannie Mae rules ----------
def base_facts(contrib=216_000, income=2_400_000, rec=430_000, study="May 2, 2022", **extra):
    f = {"annual_reserve_contribution": fact(contrib), "annual_assessment_income": fact(income),
         "recommended_reserve_contribution": fact(rec), "reserve_study_date": fact(study),
         "reserve_study_independent": fact(True)}
    f.update(extra)
    return f


def status(results, prefix):
    return next(r["status"] for r in results if r["rule"].startswith(prefix))


def test_fannie_harbor_point_fails_10_and_15_and_study_age():
    r = fannie.check(base_facts(), as_of=date(2026, 11, 20))
    assert status(r, "Reserve contribution >= 10%") == "fail"     # 9%
    assert status(r, "Reserve contribution >= 15%") == "fail"
    assert status(r, "Reserve study <= 3") == "fail"              # 4.5 yrs old
    assert fannie.summary(r) == "Not eligible as submitted"


def test_fannie_healthy_building_passes():
    f = base_facts(contrib=207_360, income=1_152_000, rec=195_000, study="March 10, 2025")
    r = fannie.check(f, as_of=date(2026, 11, 20))
    assert status(r, "Reserve contribution >= 15%") == "pass"     # 18%
    assert fannie.summary(r) == "Meets checked requirements"


def test_fannie_structural_concern_fails_and_unverified_ignored():
    r = fannie.check(base_facts(contrib=400_000, income=2_000_000, rec=300_000, study="March 10, 2025",
                                structural_concern=fact(True)), as_of=date(2026, 11, 20))
    assert status(r, "No critical repairs") == "fail"
    r2 = fannie.check(base_facts(contrib=400_000, income=2_000_000, rec=300_000, study="March 10, 2025",
                                 structural_concern=fact(True, verified=False)), as_of=date(2026, 11, 20))
    assert status(r2, "No critical repairs") == "pass"


# ---------- features, model, score ----------
def test_features_derived_from_facts():
    facts = base_facts() | {"reserve_balance": fact(1_100_000), "fully_funded_balance": fact(2_500_000),
                            "insurance_premium_current": fact(410_000), "insurance_premium_prior": fact(300_000)}
    feats, prov = risk_model.facts_to_features(facts, None, {"composite": 60}, "TX", True)
    assert feats["pct_funded"] == pytest.approx(44.0)
    assert feats["reserve_contrib_pct"] == pytest.approx(9.0)
    assert feats["premium_change_pct"] == pytest.approx(36.67, abs=0.01)
    assert prov["roof_condition"] == "default" and prov["climate_risk"] == "climate"


def test_model_orders_risk_sensibly():
    good = {"age_years": 20, "stories": 3, "units": 96, "coastal": 0, "pct_funded": 85, "reserve_contrib_pct": 18,
            "contrib_vs_recommended": 1.05, "premium_change_pct": 8, "nonrenewal": 0, "deferred_maintenance": 0,
            "structural_finding": 0, "litigation": 0, "prior_sa_5y": 0, "roof_condition": 5, "facade_condition": 5, "climate_risk": 20}
    bad = good | {"age_years": 48, "stories": 12, "coastal": 1, "pct_funded": 25, "reserve_contrib_pct": 9, "contrib_vs_recommended": 0.5,
                  "premium_change_pct": 140, "nonrenewal": 1, "deferred_maintenance": 3, "structural_finding": 1,
                  "roof_condition": 2, "facade_condition": 2, "climate_risk": 85}
    pg, pb = risk_model.predict(good)["probability"], risk_model.predict(bad)["probability"]
    assert pg < 0.25 < 0.6 < pb
    s_good, s_bad = score.compute(good, pg, False), score.compute(bad, pb, True)
    assert s_good["band"] == "green" and s_bad["band"] == "red"


def test_climate_composite_worst_peril_dominates():
    assert climate.composite({"flood": 0, "wind": 0, "wildfire": 90, "heat": 0}) > 40
