"""Climate exposure. PoC uses illustrative per-building scores stored in building.json.

Production plug-ins (all have free/public tiers): FEMA National Flood Hazard Layer,
NOAA sea-level rise & hurricane tracks, USFS Wildfire Hazard Potential, NASA/NOAA heat.
"""
from __future__ import annotations

WEIGHTS = {"flood": 0.35, "wind": 0.30, "wildfire": 0.25, "heat": 0.10}


def composite(climate: dict) -> float:
    """Weighted blend with a 'worst peril' kicker - one extreme peril dominates insurability."""
    if not climate:
        return 40.0
    blend = sum(climate.get(k, 0) * w for k, w in WEIGHTS.items())
    worst = max(climate.get(k, 0) for k in WEIGHTS)
    return round(0.6 * blend + 0.4 * worst, 1)


def profile(meta: dict) -> dict:
    c = meta.get("climate") or {}
    return {"perils": c, "composite": composite(c), "source": meta.get("climate_source", "illustrative")}
