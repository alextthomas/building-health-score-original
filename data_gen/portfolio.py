"""Synthetic portfolio of condo/HOA buildings for training the special-assessment model.

IMPORTANT (say this in the pitch): this is *synthetic* data. The relationships are a
documented, plausible "ground truth" (see `true_logit`) informed by public research:
- 74% of associations are <70% funded (Association Reserves, Nov 2025)
- master-policy premiums spiking in FL/CA/TX; carriers non-renew on condition & claims
- Florida SIRS rules surfacing structural findings and special assessments
With a real lender/insurer data partner, the same pipeline retrains on real outcomes.

Run:  uv run python -m data_gen.portfolio
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from app.features import FEATURE_NAMES, LABEL
from config import PORTFOLIO_CSV

STATES = {  # state: (weight, coastal_prob, climate_base, premium_change_mean)
    "FL": (0.20, 0.65, 62, 45),
    "CA": (0.14, 0.35, 58, 40),
    "TX": (0.10, 0.25, 50, 30),
    "NY": (0.08, 0.30, 35, 18),
    "IL": (0.07, 0.05, 25, 12),
    "AZ": (0.06, 0.00, 45, 15),
    "CO": (0.06, 0.00, 40, 20),
    "NC": (0.06, 0.30, 42, 20),
    "WA": (0.06, 0.25, 30, 12),
    "OH": (0.06, 0.00, 20, 10),
    "MA": (0.05, 0.40, 30, 14),
    "NJ": (0.06, 0.45, 38, 16),
}


def true_logit(df: pd.DataFrame) -> np.ndarray:
    """The documented 'ground truth' risk relationship used to simulate outcomes."""
    hinge = lambda s, k: np.maximum(0, s - k)  # noqa: E731  (threshold effects are realistic)
    z = (
        -3.1
        # funding: little effect when healthy, steep once reserves get thin
        + 0.075 * hinge(45 - df.pct_funded, 0)
        - 0.010 * hinge(df.pct_funded - 45, 0)
        - 0.050 * (df.reserve_contrib_pct - 12)
        - 1.100 * hinge(0.75 - df.contrib_vs_recommended, 0) * 3
        # age: flat until ~35-40 yrs (milestone inspection era), then rising
        + 0.060 * hinge(df.age_years - 35, 0)
        # insurance shock matters past ~50% premium jump
        + 0.020 * hinge(df.premium_change_pct - 50, 0)
        + 0.900 * df.nonrenewal
        + 0.300 * df.deferred_maintenance
        + 1.200 * df.structural_finding
        + 0.700 * df.litigation
        + 0.400 * df.prior_sa_5y
        + 0.550 * hinge(3 - df.roof_condition, 0)
        + 0.550 * hinge(3 - df.facade_condition, 0)
        + 0.015 * hinge(df.climate_risk - 55, 0)
        + 0.250 * df.coastal
        # interactions: structural finding is far worse when reserves are thin / building is tall
        + 1.300 * df.structural_finding * (df.pct_funded < 40)
        + 0.600 * df.structural_finding * (df.stories >= 7)
    )
    return z.to_numpy()


def generate(n: int = 4000, seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    names = list(STATES)
    w = np.array([STATES[s][0] for s in names]); w = w / w.sum()
    state = rng.choice(names, size=n, p=w)

    coastal = np.array([rng.random() < STATES[s][1] for s in state]).astype(int)
    age = rng.uniform(2, 60, n).round(0)
    stories = np.where(rng.random(n) < 0.55, rng.integers(2, 5, n), rng.integers(5, 30, n))
    units = np.clip((stories * rng.uniform(4, 14, n)).round(0), 8, 600)

    # Funding skews low: ~3/4 under 70% funded.
    pct_funded = np.clip(rng.beta(1.9, 2.9, n) * 130, 3, 140).round(1)
    reserve_contrib_pct = np.clip(rng.normal(11 + 0.06 * (pct_funded - 50), 4.5, n), 1, 40).round(1)
    contrib_vs_rec = np.clip(rng.normal(0.55 + 0.006 * pct_funded, 0.18, n), 0.1, 1.6).round(2)

    climate = np.array([STATES[s][2] for s in state]) + 18 * coastal + rng.normal(0, 10, n)
    climate = np.clip(climate, 0, 100).round(0)
    premium_change = np.array([STATES[s][3] for s in state]) + 0.6 * (climate - 40) + rng.normal(0, 18, n)
    premium_change = np.clip(premium_change, -10, 400).round(0)

    p_nonrenew = 1 / (1 + np.exp(-(-4.0 + 0.025 * premium_change + 0.03 * (climate - 40))))
    nonrenewal = (rng.random(n) < p_nonrenew).astype(int)

    roof = np.clip(np.round(5 - age / 18 + rng.normal(0, 0.8, n)), 1, 5)
    facade = np.clip(np.round(5 - age / 20 - 0.4 * coastal + rng.normal(0, 0.8, n)), 1, 5)

    p_struct = 1 / (1 + np.exp(-(-4.2 + 0.05 * age + 0.06 * stories + 0.8 * coastal)))
    structural = (rng.random(n) < p_struct).astype(int)
    deferred = rng.poisson(np.clip(0.4 + 0.03 * age - 0.012 * (pct_funded - 50), 0.1, 5))
    deferred = np.clip(deferred, 0, 6)
    litigation = (rng.random(n) < 0.06 + 0.06 * structural).astype(int)
    prior_sa = (rng.random(n) < 0.12 + 0.002 * age).astype(int)

    df = pd.DataFrame({
        "building_id": [f"SYN-{i:05d}" for i in range(n)],
        "state": state,
        "age_years": age,
        "stories": stories,
        "units": units,
        "coastal": coastal,
        "pct_funded": pct_funded,
        "reserve_contrib_pct": reserve_contrib_pct,
        "contrib_vs_recommended": contrib_vs_rec,
        "premium_change_pct": premium_change,
        "nonrenewal": nonrenewal,
        "deferred_maintenance": deferred,
        "structural_finding": structural,
        "litigation": litigation,
        "prior_sa_5y": prior_sa,
        "roof_condition": roof,
        "facade_condition": facade,
        "climate_risk": climate,
    })
    p = 1 / (1 + np.exp(-true_logit(df)))
    df["true_probability"] = p.round(4)
    df[LABEL] = (rng.random(n) < p).astype(int)
    assert all(c in df.columns for c in FEATURE_NAMES)
    return df


if __name__ == "__main__":
    df = generate()
    df.to_csv(PORTFOLIO_CSV, index=False)
    print(f"wrote {len(df)} buildings -> {PORTFOLIO_CSV}")
    print(f"share <70% funded: {(df.pct_funded < 70).mean():.0%}")
    print(f"special assessment rate: {df[LABEL].mean():.0%}")
