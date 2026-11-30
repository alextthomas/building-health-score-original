"""Map verified document facts (+ vision + climate) to model features and predict
P(special assessment > $5k/unit within 3 years) with per-feature explanations."""
from __future__ import annotations

from datetime import date
from functools import lru_cache

import lightgbm as lgb
import numpy as np
import pandas as pd

from app.features import FEATURE_NAMES, FEATURES
from config import MODEL_DIR


def _v(facts, f):
    x = facts.get(f)
    return x["value"] if x and x.get("verified") and x["value"] not in (None, "") else None


def facts_to_features(facts: dict, vision: dict | None, climate: dict, state: str | None = None,
                      coastal_hint: bool | None = None) -> tuple[dict, dict]:
    """Returns (features, provenance). provenance[f] in {'documents','photos','climate','default','derived'}."""
    feats, prov = {}, {}

    def put(name, value, source):
        if value is None:
            feats[name], prov[name] = FEATURES[name][2], "default"
        else:
            feats[name], prov[name] = float(value), source

    yb = _v(facts, "year_built")
    put("age_years", (date.today().year - yb) if yb else None, "documents")
    put("stories", _v(facts, "stories"), "documents")
    put("units", _v(facts, "units"), "documents")
    put("coastal", None if coastal_hint is None else int(coastal_hint), "climate")

    pf = _v(facts, "percent_funded")
    rb, ff = _v(facts, "reserve_balance"), _v(facts, "fully_funded_balance")
    if pf is None and rb and ff:
        put("pct_funded", rb / ff * 100, "derived")
    else:
        if pf is not None and pf <= 1.5:  # model returned a fraction
            pf *= 100
        put("pct_funded", pf, "documents")

    inc, rc, rec = _v(facts, "annual_assessment_income"), _v(facts, "annual_reserve_contribution"), _v(facts, "recommended_reserve_contribution")
    put("reserve_contrib_pct", (rc / inc * 100) if inc and rc is not None else None, "derived")
    put("contrib_vs_recommended", (rc / rec) if rec and rc is not None else None, "derived")

    cur, prior = _v(facts, "insurance_premium_current"), _v(facts, "insurance_premium_prior")
    put("premium_change_pct", ((cur / prior - 1) * 100) if cur and prior else None, "derived")
    nr = _v(facts, "insurance_nonrenewal_or_surplus")
    put("nonrenewal", None if nr is None else int(nr), "documents")

    dm = _v(facts, "deferred_maintenance")
    put("deferred_maintenance", len(dm) if isinstance(dm, list) else 0, "documents")
    sc = _v(facts, "structural_concern")
    put("structural_finding", int(bool(sc)), "documents")
    lit = _v(facts, "litigation")
    put("litigation", int(bool(lit)), "documents")
    psa = _v(facts, "prior_special_assessment_5y")
    put("prior_sa_5y", int(bool(psa)), "documents")

    v = vision or {}
    put("roof_condition", v.get("roof_condition"), "photos")
    put("facade_condition", v.get("facade_condition"), "photos")
    put("climate_risk", climate.get("composite"), "climate")
    return feats, prov


@lru_cache(maxsize=1)
def _booster() -> lgb.Booster:
    return lgb.Booster(model_file=str(MODEL_DIR / "sa_model.txt"))


def predict(features: dict) -> dict:
    X = pd.DataFrame([[features[f] for f in FEATURE_NAMES]], columns=FEATURE_NAMES)
    b = _booster()
    p = float(b.predict(X)[0])
    contrib = b.predict(X, pred_contrib=True)[0]  # log-odds contributions + bias (last)
    drivers = []
    for f, c in zip(FEATURE_NAMES, contrib[:-1]):
        if abs(c) < 0.02:
            continue
        drivers.append({"feature": f, "label": FEATURES[f][0], "value": features[f],
                        "unit": FEATURES[f][1], "impact": round(float(c), 3),
                        "direction": "raises" if c > 0 else "lowers"})
    drivers.sort(key=lambda d: -abs(d["impact"]))
    return {"probability": round(p, 4), "base_log_odds": round(float(contrib[-1]), 3), "drivers": drivers[:8]}


def predict_sensitivity(features: dict, feature: str, values: list[float]) -> list[dict]:
    """What-if curve, e.g. how probability changes as percent funded rises."""
    rows = []
    for val in values:
        f = dict(features); f[feature] = val
        X = pd.DataFrame([[f[k] for k in FEATURE_NAMES]], columns=FEATURE_NAMES)
        rows.append({"x": val, "p": round(float(_booster().predict(X)[0]), 4)})
    return rows


def clamp(x, lo, hi):
    return float(np.clip(x, lo, hi))
