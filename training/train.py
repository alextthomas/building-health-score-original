"""Train the special-assessment model and write a model card.

Run:  uv run python -m training.train
Outputs: data/model/sa_model.txt (LightGBM), data/model/model_card.json
"""
from __future__ import annotations

import json

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.calibration import calibration_curve
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score, roc_curve
from sklearn.model_selection import train_test_split

from app.features import FEATURE_NAMES, FEATURES, LABEL
from config import MODEL_DIR, PORTFOLIO_CSV
from data_gen.portfolio import generate

PARAMS = dict(
    objective="binary",
    learning_rate=0.03,
    num_leaves=15,
    min_data_in_leaf=25,
    feature_fraction=0.85,
    bagging_fraction=0.85,
    bagging_freq=1,
    lambda_l2=1.0,
    verbose=-1,
    seed=7,
)


def main() -> dict:
    if not PORTFOLIO_CSV.exists():
        generate().to_csv(PORTFOLIO_CSV, index=False)
    df = pd.read_csv(PORTFOLIO_CSV)
    X, y = df[FEATURE_NAMES], df[LABEL]
    X_tr, X_te, y_tr, y_te = train_test_split(X, y, test_size=0.25, random_state=7, stratify=y)
    X_fit, X_val, y_fit, y_val = train_test_split(X_tr, y_tr, test_size=0.2, random_state=7, stratify=y_tr)

    booster = lgb.train(
        PARAMS,
        lgb.Dataset(X_fit, y_fit),
        num_boost_round=2000,
        valid_sets=[lgb.Dataset(X_val, y_val)],
        callbacks=[lgb.early_stopping(100, verbose=False)],
    )
    p_te = booster.predict(X_te, num_iteration=booster.best_iteration)

    # Baseline for the pitch: "does ML beat a simple rule / linear model?"
    rule = (100 - X_te.pct_funded) / 100  # naive: lower funding = higher risk
    logit = LogisticRegression(max_iter=2000).fit(X_tr, y_tr)
    p_lr = logit.predict_proba(X_te)[:, 1]
    oracle = df.loc[X_te.index, "true_probability"]  # best achievable given the simulation

    frac_pos, mean_pred = calibration_curve(y_te, p_te, n_bins=10, strategy="quantile")
    fpr, tpr, _ = roc_curve(y_te, p_te)
    idx = np.linspace(0, len(fpr) - 1, 40).astype(int)
    gain = booster.feature_importance("gain")
    importance = sorted(
        ({"feature": f, "label": FEATURES[f][0], "gain": float(g)} for f, g in zip(FEATURE_NAMES, gain)),
        key=lambda d: -d["gain"],
    )
    total = sum(d["gain"] for d in importance) or 1
    for d in importance:
        d["share"] = round(d["gain"] / total, 4)

    card = {
        "model": "LightGBM gradient-boosted trees",
        "target": "Special assessment > $5,000/unit within 3 years",
        "data": "Synthetic portfolio (documented ground-truth simulation) - replace with partner data",
        "n_train": int(len(X_tr)),
        "n_test": int(len(X_te)),
        "base_rate": round(float(y.mean()), 4),
        "best_iteration": int(booster.best_iteration),
        "metrics": {
            "auc": round(roc_auc_score(y_te, p_te), 4),
            "brier": round(brier_score_loss(y_te, p_te), 4),
            "auc_rule_pct_funded_only": round(roc_auc_score(y_te, rule), 4),
            "auc_logistic_regression": round(roc_auc_score(y_te, p_lr), 4),
            "auc_oracle_true_probability": round(roc_auc_score(y_te, oracle), 4),
        },
        "calibration": [{"predicted": round(float(a), 4), "observed": round(float(b), 4)} for a, b in zip(mean_pred, frac_pos)],
        "roc": [{"fpr": round(float(fpr[i]), 4), "tpr": round(float(tpr[i]), 4)} for i in idx],
        "importance": importance,
        "features": {k: {"label": v[0], "unit": v[1]} for k, v in FEATURES.items()},
    }
    booster.save_model(str(MODEL_DIR / "sa_model.txt"), num_iteration=booster.best_iteration)
    (MODEL_DIR / "model_card.json").write_text(json.dumps(card, indent=2))
    print(json.dumps(card["metrics"], indent=2))
    return card


if __name__ == "__main__":
    main()
