"""Single source of truth for the risk-model feature set.

Used by: data_gen/portfolio.py (synthetic training data), training/train.py,
app/risk_model.py (mapping extracted document facts -> model inputs) and the UI.
"""
from __future__ import annotations

# name -> (plain-English label, unit/description, default used when a fact is missing)
FEATURES: dict[str, tuple[str, str, float]] = {
    "age_years":              ("Building age", "years", 30.0),
    "stories":                ("Stories", "count", 4.0),
    "units":                  ("Units", "count", 80.0),
    "coastal":                ("Coastal location", "0/1", 0.0),
    "pct_funded":             ("Reserve percent funded", "% of fully funded", 50.0),
    "reserve_contrib_pct":    ("Reserve contribution", "% of assessment income", 10.0),
    "contrib_vs_recommended": ("Contribution vs. study recommendation", "ratio", 0.9),
    "premium_change_pct":     ("Insurance premium change (1 yr)", "%", 15.0),
    "nonrenewal":             ("Insurer non-renewal / surplus lines", "0/1", 0.0),
    "deferred_maintenance":   ("Deferred maintenance items", "count", 1.0),
    "structural_finding":     ("Structural concern documented", "0/1", 0.0),
    "litigation":             ("Active litigation", "0/1", 0.0),
    "prior_sa_5y":            ("Special assessment in past 5 yrs", "0/1", 0.0),
    "roof_condition":         ("Roof condition", "1 (poor) - 5 (good)", 3.0),
    "facade_condition":       ("Facade condition", "1 (poor) - 5 (good)", 3.0),
    "climate_risk":           ("Climate risk composite", "0-100", 40.0),
}

FEATURE_NAMES = list(FEATURES.keys())
LABEL = "special_assessment_3y"  # 1 = special assessment > $5k/unit within 3 years


def label_for(name: str) -> str:
    return FEATURES[name][0]
