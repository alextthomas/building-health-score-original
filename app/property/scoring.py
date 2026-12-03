"""Section scores (0-100, higher = better for the buyer), plain-English reasons, buyer-weighted fit,
and insurance/inspection implications.

Fair Housing by design: we score *property & place facts* (hazards, distances, reported crime rates,
noise sources). No demographic inputs, and no single "neighborhood grade" - the buyer sets priorities.
"""
from __future__ import annotations

import math

from app.property.units import fmt_dist

RATING_PTS = {"Very Low": 0, "Relatively Low": 1, "Relatively Moderate": 2, "Relatively High": 3, "Very High": 4}
SECTIONS = {
    "hazards": "Natural hazards & flood",
    "safety": "Reported crime",
    "schools": "School access",
    "convenience": "Everyday convenience",
    "quiet": "Noise & environment",
}
DEFAULT_WEIGHTS = {"hazards": 3, "safety": 3, "schools": 2, "convenience": 2, "quiet": 2}


def _clamp(x):
    return max(0, min(100, round(x)))


def hazards(nri: dict | None, flood: dict | None) -> dict:
    reasons, parts = [], []
    if nri:
        pts = {k: RATING_PTS[v] for k, v in nri["hazards"].items() if v in RATING_PTS}
        if pts:
            ordered = sorted(pts.values(), reverse=True)
            top3 = sum(ordered[:3]) / min(3, len(ordered))
            parts.append((0.6, 100 - ordered[0] * 15 - top3 * 7))
            high = [k for k, v in nri["hazards"].items() if v in ("Very High", "Relatively High")]
            reasons += [f"{h}: {nri['hazards'][h]} (FEMA National Risk Index)" for h in high[:6]]
            if not high:
                reasons.append(f"No hazard rated high; overall FEMA risk rating: {nri.get('overall_rating')}")
    if flood:
        z, sub = flood.get("zone"), (flood.get("subtype") or "").upper()
        if flood.get("sfha"):
            s = 10 if z and z.startswith("V") else 25
            reasons.insert(0, f"FEMA flood zone {z}: Special Flood Hazard Area (1% annual chance flood)")
        elif z is None:
            s = None
            reasons.append("Not covered by FEMA digital flood maps")
        elif "0.2" in sub or "LEVEE" in sub:
            s = 65
            reasons.append(f"FEMA flood zone {z}: moderate flood risk ({sub.title()})")
        else:
            s = 95
            reasons.append(f"FEMA flood zone {z}: minimal flood hazard")
        if s is not None:
            parts.append((0.4, s))
    if not parts:
        return {"score": None, "reasons": ["Hazard data unavailable"]}
    w = sum(p[0] for p in parts)
    return {"score": _clamp(sum(p[0] * p[1] for p in parts) / w), "reasons": reasons}


def safety(crime: dict | None) -> dict:
    if not crime or not crime.get("violent_crime"):
        return {"score": None, "reasons": ["Crime data unavailable for this area"]}
    ratios, reasons = [], []
    for kind, wt, label in (("violent_crime", 0.6, "Violent"), ("property_crime", 0.4, "Property")):
        d = crime.get(kind) or {}
        loc = d.get("local")
        comps = [loc / d[k] for k in ("state", "us") if loc is not None and d.get(k)]
        if comps:
            r = sum(comps) / len(comps)
            ratios.append((wt, r))
            vs_state = f"{loc / d['state']:.1f}x the {crime.get('state_name') or 'state'} rate" if d.get("state") else ""
            reasons.append(f"{label} crime: {loc:,.0f} per 100k ({vs_state}; US {d.get('us') or 0:,.0f})")
    if not ratios:
        return {"score": None, "reasons": ["Agency did not report comparable data"]}
    r = math.exp(sum(w * math.log(max(x, 0.05)) for w, x in ratios) / sum(w for w, _ in ratios))
    reasons.append(f"Reporting agency: {crime['agency']} ({crime.get('year')}); city/county level, not block level")
    return {"score": _clamp(70 - 45 * math.log2(r)), "reasons": reasons}


def tiered(km, walk, drive, far=None):
    """Distance score that works for city AND suburb: walkable=100, short drive=100->65, farther=65->35, none=15."""
    if km is None:
        return 15
    if km <= walk:
        return 100
    if km <= drive:
        return 100 - 35 * (km - walk) / (drive - walk)
    far = far or drive * 2
    return max(35, 65 - 30 * (km - drive) / max(far - drive, 0.1))


def schools(rows: list[dict] | None) -> dict:
    if rows is None:
        return {"score": None, "reasons": ["School data unavailable"]}
    reasons, scores = [], []
    for level in ("elementary", "middle", "high"):
        cands = [r for r in rows if r["level"] == level]
        combo = [r for r in rows if r["level"] == "combined/other"]
        best = cands[0] if cands else (combo[0] if combo else None)
        if best:
            s = tiered(best["km"], 1.5, 8.0, 12.0) - (0 if cands else 5)
            scores.append(max(0, s))
            reasons.append(f"Nearest {level}: {best['name'].title()} ({fmt_dist(best['km'])})")
        else:
            scores.append(30)
            reasons.append(f"No {level} school identified within {fmt_dist(10)} (level is inferred from names; check with the district)")
    reasons.append("Distance only - assigned schools and bus service depend on district attendance zones")
    return {"score": _clamp(sum(scores) / 3), "reasons": reasons}


CONV = {  # category: (weight, walkable km, short-drive km, label)
    "grocery": (0.22, 1.0, 5, "Grocery"), "healthcare": (0.18, 1.5, 8, "Healthcare"),
    "pharmacy": (0.14, 1.0, 5, "Pharmacy"), "park": (0.12, 0.8, 3, "Park/playground"),
    "dining": (0.10, 1.0, 3, "Restaurants/cafés"), "library": (0.08, 1.5, 8, "Library"),
    "fitness": (0.06, 1.0, 5, "Gym/sports"),
}
TRANSIT_WEIGHT = 0.10  # bonus-style: car-dependent areas aren't zeroed out


def convenience(am: dict | None) -> dict:
    if not am:
        return {"score": None, "reasons": ["Amenity data unavailable"]}
    total, reasons = 0.0, []
    for cat, (w, walk, drive, label) in CONV.items():
        d = am.get(cat) or {}
        km = d.get("nearest_km")
        total += w * tiered(km, walk, drive, d.get("radius_km"))
        if km is not None:
            how = "walkable" if km <= walk else "short drive" if km <= drive else "longer drive"
            reasons.append(f"{label}: {fmt_dist(km)}, {how} ({d['count']} within {fmt_dist(d['radius_km'])})")
        else:
            reasons.append(f"{label}: none found within {fmt_dist(d.get('radius_km'))} (may be unmapped)")
    t = (am.get("transit") or {}).get("nearest_km")
    total += TRANSIT_WEIGHT * (100 if t is not None and t <= 0.4 else 75 if t is not None else 45)
    reasons.append(f"Transit stop: {fmt_dist(t)}" if t is not None else f"Car-dependent: no transit stop within {fmt_dist(1)}")
    return {"score": _clamp(total), "reasons": reasons}


ENV_PENALTY = {  # category: [(within_km, penalty, phrase)]; {d} = within_km shown in US units
    "major road": [(0.15, 35, "highway/major road within {d} (noise, air quality)"), (0.6, 15, "major road within {d}")],
    "railway": [(0.2, 25, "rail line within {d} (noise/vibration)"), (0.6, 10, "rail line within {d}")],
    "airport": [(3, 30, "airport within {d} (possible flight-path noise)"), (6, 12, "airport within {d}")],
    "industrial area": [(0.5, 15, "industrial land use within {d}")],
    "landfill": [(2, 20, "landfill within {d}")],
    "power plant": [(2, 15, "power plant within {d}")],
}


def quiet(env: dict | None) -> dict:
    if not env:
        return {"score": None, "reasons": ["Environment data unavailable"]}
    s, reasons = 100, []
    for cat, rules in ENV_PENALTY.items():
        km = (env.get(cat) or {}).get("nearest_km")
        if km is None:
            continue
        for within, pen, phrase in rules:
            if km <= within:
                s -= pen
                phrase = phrase.format(d=fmt_dist(within))
                reasons.append(f"{phrase[0].upper() + phrase[1:]} ({fmt_dist(km)})")
                break
    if not reasons:
        reasons.append("No major noise or industrial sources detected nearby")
    return {"score": _clamp(s), "reasons": reasons}


def fit(sections: dict, weights: dict | None = None) -> int | None:
    w = weights or DEFAULT_WEIGHTS
    num = sum(w.get(k, 0) * v["score"] for k, v in sections.items() if v["score"] is not None)
    den = sum(w.get(k, 0) for k, v in sections.items() if v["score"] is not None)
    return round(num / den) if den else None


def implications(flood, nri, crime, env, housing) -> list[dict]:
    """Concrete insurance / inspection / disclosure items a buyer should act on."""
    out = []
    add = lambda sev, title, detail, src: out.append({"severity": sev, "title": title, "detail": detail, "source": src})  # noqa: E731
    if flood and flood.get("sfha"):
        add("high", "Flood insurance likely required",
            f"Zone {flood['zone']} is a FEMA Special Flood Hazard Area. Federally backed mortgages require flood insurance; "
            "get an elevation certificate and NFIP/private quotes before making an offer.", "FEMA NFHL")
    hz = (nri or {}).get("hazards", {})
    hi = lambda k: hz.get(k) in ("Very High", "Relatively High")  # noqa: E731
    if hi("Hurricane") or hi("Coastal flooding"):
        add("high", "Wind/hurricane exposure",
            "Expect a separate hurricane/named-storm deductible. Ask for a wind-mitigation inspection, roof age, and impact-rated openings.", "FEMA NRI")
    if hi("Wildfire"):
        add("high", "Wildfire insurability",
            "Insurers in high wildfire areas may non-renew or require hardening. Get insurance quotes early; check defensible space and ember-resistant vents.", "FEMA NRI")
    if hi("Hail"):
        add("medium", "Hail-prone area", "Ask for roof age, material (impact-resistant shingles), and prior hail claims; roof replacement may be needed for coverage.", "FEMA NRI")
    if hi("Earthquake"):
        add("medium", "Earthquake exposure", "Standard policies exclude earthquakes; consider separate coverage and ask about seismic retrofitting.", "FEMA NRI")
    if hi("Tornado") or hi("Strong wind"):
        add("medium", "Severe wind/tornado", "Check roof-to-wall connections and whether there is a safe room or basement.", "FEMA NRI")
    if hi("Heat wave"):
        add("low", "Extreme heat", "Confirm HVAC age and capacity; budget for cooling costs.", "FEMA NRI")
    if hi("Winter weather") or hi("Ice storm") or hi("Cold wave"):
        add("low", "Winter weather", "Inspect insulation, pipes, and for ice-dam history.", "FEMA NRI")
    yb = (housing or {}).get("median_year_built")
    if yb and yb < 1978:
        add("medium", "Older housing stock in this area",
            f"Median year built here is {int(yb)}. Homes built before 1978 require a lead-based paint disclosure; also ask about asbestos, wiring, and plumbing updates.", "US Census ACS")
    if crime and crime.get("violent_crime", {}).get("local") and crime["violent_crime"].get("state") \
            and crime["violent_crime"]["local"] > 1.5 * crime["violent_crime"]["state"]:
        add("medium", "Higher reported crime than state average",
            "Reported rates are city/county-wide. Review local police incident maps for the specific blocks and ask about building security.", "FBI CDE")
    a = (env or {}).get("airport", {}).get("nearest_km")
    if a is not None and a <= 6:
        add("low", "Airport nearby", f"An airport is {fmt_dist(a)} away; check the airport's published noise contours and flight paths.", "OpenStreetMap")
    r = (env or {}).get("major road", {}).get("nearest_km")
    if r is not None and r <= 0.15:
        add("low", "Next to a major road", "Visit at rush hour to judge noise; consider air filtration.", "OpenStreetMap")
    return out
