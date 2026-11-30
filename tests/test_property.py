import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.property import cache, scoring, sources, summary
from config import APP_PASSPHRASE


# ---------- scoring ----------
def test_flood_sfha_drives_hazard_score_and_insurance_item():
    nri = {"hazards": {"Hurricane": "Relatively High", "Coastal flooding": "Relatively Moderate", "Hail": "Very Low"}, "overall_rating": "Relatively High"}
    flood = {"zone": "AE", "sfha": True, "subtype": None, "bfe": 8}
    h = scoring.hazards(nri, flood)
    assert h["score"] < 45 and "Special Flood Hazard Area" in h["reasons"][0]
    titles = [i["title"] for i in scoring.implications(flood, nri, None, None, None)]
    assert "Flood insurance likely required" in titles and "Wind/hurricane exposure" in titles


def test_minimal_hazard_scores_high():
    nri = {"hazards": {"Hurricane": "Very Low", "Hail": "Relatively Low"}, "overall_rating": "Very Low"}
    assert scoring.hazards(nri, {"zone": "X", "sfha": False, "subtype": "AREA OF MINIMAL FLOOD HAZARD"})["score"] >= 85


def test_safety_relative_to_state_and_us():
    base = {"agency": "Test PD", "year": 2024, "state_name": "Colorado"}
    avg = scoring.safety({**base, "violent_crime": {"local": 300, "state": 300, "us": 300}, "property_crime": {"local": 1800, "state": 1800, "us": 1800}})
    high = scoring.safety({**base, "violent_crime": {"local": 1200, "state": 300, "us": 300}, "property_crime": {"local": 7200, "state": 1800, "us": 1800}})
    assert avg["score"] == 70 and high["score"] < 10
    assert scoring.safety(None)["score"] is None


def test_fit_respects_buyer_weights_and_skips_missing():
    secs = {"hazards": {"score": 20}, "safety": {"score": None}, "schools": {"score": 100}}
    assert scoring.fit(secs, {"hazards": 4, "safety": 4, "schools": 0}) == 20
    assert scoring.fit(secs, {"hazards": 0, "safety": 4, "schools": 4}) == 100


def test_suburban_drive_distances_are_not_punished_like_missing():
    # Anderson, SC-style suburb: everything a short drive away, no transit
    am = {c: {"nearest_km": km, "count": 2, "radius_km": 8} for c, km in
          {"grocery": 1.2, "pharmacy": 3.0, "healthcare": 4.0, "park": 1.2, "dining": 0.9, "library": 6.0, "fitness": 3.0}.items()}
    am["transit"] = {"nearest_km": None, "count": 0, "radius_km": 1}
    c = scoring.convenience(am)
    assert 70 <= c["score"] <= 90 and any("Car-dependent" in r for r in c["reasons"])
    city = {k: {**v, "nearest_km": 0.3} for k, v in am.items()}
    assert scoring.convenience(city)["score"] >= 95
    rows = [{"name": "Centerville Elementary", "level": "elementary", "km": 3.5},
            {"name": "Westside High", "level": "high", "km": 4.9}, {"name": "McCants Middle", "level": "middle", "km": 6.2}]
    assert scoring.schools(rows)["score"] >= 75


def test_quiet_penalizes_noise_sources():
    env = {"major road": {"nearest_km": 0.1}, "airport": {"nearest_km": 2.0}, "railway": {"nearest_km": None}}
    q = scoring.quiet(env)
    assert q["score"] == 35 and len(q["reasons"]) == 2


def test_old_housing_triggers_lead_paint_item():
    assert any("lead-based paint" in i["detail"] for i in scoring.implications(None, None, None, None, {"median_year_built": 1965}))


# ---------- sources ----------
def test_school_level_inference():
    assert sources.school_level("Paradise Junior High") == "middle"
    assert sources.school_level("MIAMI BEACH SENIOR HIGH SCHOOL") == "high"
    assert sources.school_level("AUSTIN EL") == "elementary"
    assert sources.school_level("MOODY EARLY CHILDHOOD CENTER") == "preschool"


def test_pick_agency_prefers_city_pd_over_university():
    ags = [{"agency_name": "University of Denver", "agency_type_name": "University", "latitude": 39.7, "longitude": -104.9, "ori": "U"},
           {"agency_name": "Denver Police Department", "agency_type_name": "City", "latitude": 39.7, "longitude": -104.9, "ori": "D"},
           {"agency_name": "Aurora Police Department", "agency_type_name": "City", "latitude": 39.72, "longitude": -104.8, "ori": "A"}]
    assert sources.pick_agency(ags, "Denver", 39.74, -104.98)["ori"] == "D"
    assert sources.pick_agency(ags, "Nowhere", 39.72, -104.81)["ori"] == "A"  # nearest fallback


def test_cache_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setattr(cache, "CACHE_DIR", tmp_path)
    cache.put("x", "k", {"a": 1})
    assert cache.get("x", "k") == {"a": 1}
    assert cache.get("x", "missing") is None


def test_source_failure_degrades_gracefully(tmp_path, monkeypatch):
    monkeypatch.setattr(cache, "CACHE_DIR", tmp_path)
    def boom(*a, **k):
        raise httpx.ConnectError("offline")
    monkeypatch.setattr(sources.httpx, "request", boom)
    monkeypatch.setattr(sources.time, "sleep", lambda s: None)
    r = sources.flood_zone(10.0, 10.0)
    assert r["status"] == "unavailable" and "ConnectError" in r["note"]


# ---------- Fair Housing guardrails ----------
def test_summary_inputs_exclude_demographics_and_filter_output(monkeypatch):
    r = {"address": "1 Test St", "sources": {"housing": {"status": "ok", "data": {"median_home_value": 1}}},
         "sections": {"hazards": {"score": 50}}, "implications": []}
    facts = summary._facts(r)
    blob = str(facts).lower()
    assert not any(w in blob for w in ("race", "ethnic", "income", "religion"))
    monkeypatch.setattr(summary.llm, "chat_json", lambda s, u: {
        "what_to_know": ["Flood zone AE [FEMA flood map]", "A good neighborhood for families [Census ACS]"],
        "questions": ["What is the roof age?"]})
    out = summary.brief(r)
    assert out["what_to_know"] == ["Flood zone AE [FEMA flood map]"]


# ---------- API ----------
def test_property_routes_require_auth_and_validate():
    fresh = TestClient(app)
    assert fresh.get("/api/property").status_code == 401
    c = TestClient(app)
    c.post("/api/login", json={"passphrase": APP_PASSPHRASE})
    assert c.get("/api/property").status_code == 200
    assert c.get("/api/property/..%2Fsecret").status_code == 404
    assert c.post("/api/property/lookup", json={"address": "x"}).status_code == 400


def test_fbi_falls_back_when_rate_limited(monkeypatch):
    from app.property import sources
    calls = []

    def fake_get(url, params=None, **kw):
        calls.append(url)
        if url.startswith(sources.FBI):
            raise sources.RateLimited("429")
        return {"ok": True}

    monkeypatch.setattr(sources, "_get", fake_get)
    monkeypatch.setattr(sources, "FBI_KEY", "real-key")
    assert sources._fbi_get("/agency/byStateAbbr/RI") == {"ok": True}
    assert calls[0].startswith(sources.FBI) and calls[1].startswith(sources.CDE)
