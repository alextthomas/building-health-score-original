"""Buyer-facing AI brief: 'What to know before you buy' + 'Questions to ask', from collected facts only."""
from __future__ import annotations

import json
import re

from app import llm
from app.property.units import fmt_dist


def _mi(km: float | None) -> str | None:
    """Pre-formatted ('0.5 mi' / '400 ft') so the brief uses exactly the numbers the report shows."""
    return None if km is None else fmt_dist(km)

TAGS = {"flood": "FEMA flood map", "nri": "FEMA Risk Index", "crime": "FBI crime data", "schools": "NCES schools",
        "amenities": "OpenStreetMap", "environment": "OpenStreetMap", "housing": "Census ACS"}

SYSTEM = """You are a careful, neutral home-buying research assistant writing for a buyer and their real-estate agent.
Use ONLY the facts provided. Never invent numbers. End every bullet with its source tag in square brackets,
exactly one of: [FEMA flood map] [FEMA Risk Index] [FBI crime data] [NCES schools] [OpenStreetMap] [Census ACS].
FAIR HOUSING RULES (mandatory): never mention or infer race, ethnicity, religion, national origin, sex, disability,
familial status, or the "type of people" in an area; never call an area good/bad/safe/unsafe/desirable/up-and-coming.
Describe property and place facts only. Crime figures are city/county-wide - say so if you mention them.
Distances are given in US units ("0.4 mi", "350 ft"): copy them exactly as written. Never use km or meters.
Return strictly valid JSON: {"what_to_know": [4-7 short bullets, most material first],
 "questions": [4-6 specific questions to ask the seller, agent, inspector or insurer]}"""

BANNED = re.compile(r"\b(race|racial|ethnic\w*|religio\w*|immigrant\w*|demographic\w*|famil(y|ies) with|"
                    r"good neighborhood|bad neighborhood|safe neighborhood|unsafe neighborhood|desirable|"
                    r"up-and-coming|type of people|kind of people)\b", re.I)


def _facts(r: dict) -> dict:
    s = r["sources"]
    d = lambda k: s.get(k, {}).get("data") if s.get(k, {}).get("status") == "ok" else None  # noqa: E731
    nri = d("nri") or {}
    am = d("amenities") or {}
    return {
        "address": r["address"],
        "flood": d("flood"),
        "fema_overall_risk": nri.get("overall_rating"),
        "hazards_rated_moderate_or_higher": {k: v for k, v in (nri.get("hazards") or {}).items()
                                             if v in ("Relatively Moderate", "Relatively High", "Very High")},
        "crime_per_100k": d("crime"),
        # distances are stored in km; the brief is written for US buyers, so give the model miles
        "nearest_schools": [{"name": x["name"], "level": x["level"], "distance": _mi(x["km"])} for x in (d("schools") or [])[:6]],
        "amenities_nearest_distance": {k: _mi(v["nearest_km"]) for k, v in am.items()},
        "noise_environment_nearest_distance": {k: _mi(v["nearest_km"]) for k, v in (d("environment") or {}).items() if v["nearest_km"] is not None},
        "housing_context": d("housing"),
        "section_scores": {k: v["score"] for k, v in r["sections"].items()},
        "insurance_and_inspection_items": [i["title"] for i in r["implications"]],
    }


def brief(r: dict) -> dict:
    out = llm.chat_json(SYSTEM, json.dumps(_facts(r), indent=1, default=str))
    clean = lambda xs: [str(x).strip() for x in (xs or []) if str(x).strip() and not BANNED.search(str(x))][:7]  # noqa: E731
    return {"what_to_know": clean(out.get("what_to_know")), "questions": clean(out.get("questions"))}
