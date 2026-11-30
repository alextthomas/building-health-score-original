"""Building Health Score (0-100, higher = healthier) with explainable sub-scores."""
from __future__ import annotations

import numpy as np

WEIGHTS = {"financial": 0.30, "physical": 0.25, "legal": 0.15, "insurance": 0.15, "climate": 0.15}
LABELS = {"financial": "Financial (reserves)", "physical": "Physical condition", "legal": "Legal & governance",
          "insurance": "Insurance", "climate": "Climate exposure"}


def _c(x):
    return float(np.clip(x, 0, 100))


def subscores(f: dict, sa_discussed: bool) -> dict:
    financial = _c(0.6 * min(f["pct_funded"], 100) + 2.0 * min(f["reserve_contrib_pct"], 20) * 0.5
                   + 20 * min(f["contrib_vs_recommended"], 1.0) - 10)
    physical = _c(100 - 45 * f["structural_finding"] - 8 * f["deferred_maintenance"]
                  - 9 * (5 - f["roof_condition"]) - 9 * (5 - f["facade_condition"]))
    legal = _c(100 - 40 * f["litigation"] - 30 * int(sa_discussed) - 10 * f["prior_sa_5y"])
    insurance = _c(100 - 0.25 * max(f["premium_change_pct"], 0) - 35 * f["nonrenewal"])
    climate = _c(100 - f["climate_risk"])
    return {"financial": round(financial), "physical": round(physical), "legal": round(legal),
            "insurance": round(insurance), "climate": round(climate)}


def band(score: float) -> str:
    return "green" if score >= 70 else "amber" if score >= 45 else "red"


def compute(features: dict, sa_probability: float, sa_discussed: bool) -> dict:
    subs = subscores(features, sa_discussed)
    weighted = sum(subs[k] * w for k, w in WEIGHTS.items())
    overall = round(0.75 * weighted + 0.25 * 100 * (1 - sa_probability))
    return {"overall": overall, "band": band(overall),
            "subscores": [{"key": k, "label": LABELS[k], "score": subs[k], "weight": WEIGHTS[k], "band": band(subs[k])} for k in WEIGHTS]}
