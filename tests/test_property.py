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

# ---------- OpenStreetMap (Overpass) reliability ----------
# Real failures seen in production: the main server answers "502 at capacity" or queues for ~50 s, and one mirror
# answered HTTP 200 with an HTML error page (which broke JSON parsing and defeated the fallback).
GROCERY = {"type": "node", "lat": 40.001, "lon": -105.0, "tags": {"shop": "supermarket", "name": "Test Market"}}
MAIN, FR, RU = "overpass-api.de", "overpass.openstreetmap.fr", "maps.mail.ru"


def _json(elements=(), **extra):
    return httpx.Response(200, json={"elements": list(elements), **extra})


BUSY = lambda code=502: httpx.Response(code, text="# 502 Gateway Timeout. This Overpass API server is currently at capacity.")  # noqa: E731
HTML_ERROR = lambda: httpx.Response(200, text='<?xml version="1.0"?><html><body>Error : runtime error: open64: 2 No such file or directory /opt/osm/db//osm3s_osm_base</body></html>')  # noqa: E731


@pytest.fixture
def overpass(tmp_path, monkeypatch):
    """Fake the public Overpass servers. `world.replies[host]` is a Response, an exception, or a list used in order."""
    monkeypatch.setattr(cache, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(sources, "_osm_failed", {})
    monkeypatch.setattr(sources.time, "sleep", lambda s: None)

    class World:
        replies: dict = {}
        calls: list = []

    w = World()
    w.calls = []

    def fake_post(url, data=None, headers=None, timeout=None, follow_redirects=None):
        host = url.split("/")[2]
        w.calls.append((host, timeout))
        r = w.replies[host]
        if isinstance(r, list):
            r = r.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    monkeypatch.setattr(sources.httpx, "post", fake_post)
    return w


def test_overpass_main_server_gets_the_longest_wait_and_a_busy_main_falls_back(overpass):
    overpass.replies = {MAIN: BUSY(), FR: _json([GROCERY]), RU: _json()}
    j = sources._overpass_fetch("q")
    assert j["elements"] == [GROCERY]
    assert overpass.calls == [(MAIN, 90), (FR, 45)]


def test_overpass_skips_servers_that_send_web_pages_or_runtime_errors(overpass):
    overpass.replies = {
        MAIN: _json(remark='runtime error: Query timed out in "query" at line 1 after 90 seconds.'),  # partial results: don't trust
        FR: HTML_ERROR(),   # HTTP 200 but not data
        RU: _json([GROCERY]),
    }
    assert sources._overpass_fetch("q")["elements"] == [GROCERY]
    assert [h for h, _ in overpass.calls] == [MAIN, FR, RU]


def test_overpass_second_round_retries_busy_servers_but_not_broken_ones(overpass):
    overpass.replies = {MAIN: [BUSY(), _json([GROCERY])], FR: [HTML_ERROR()], RU: [BUSY(503)]}
    assert sources._overpass_fetch("q")["elements"] == [GROCERY]
    assert [h for h, _ in overpass.calls] == [MAIN, FR, RU, MAIN]   # FR is not asked again


def test_overpass_timeouts_and_connection_errors_count_as_busy(overpass):
    overpass.replies = {MAIN: [httpx.ReadTimeout("slow"), httpx.ConnectError("down")], FR: [httpx.ConnectTimeout("x"), _json([GROCERY])], RU: [BUSY(429)]}
    assert sources._overpass_fetch("q")["elements"] == [GROCERY]


def test_overpass_gives_a_plain_message_and_logs_the_detail_when_every_server_fails(overpass, caplog):
    overpass.replies = {MAIN: BUSY(), FR: HTML_ERROR(), RU: [httpx.ReadTimeout("slow"), httpx.ReadTimeout("slow")]}
    with caplog.at_level("WARNING", logger="bhs.sources"):
        with pytest.raises(sources.SourceBusy) as e:
            sources._overpass_fetch("q")
    assert "busy or down" in e.value.user_message and "Try again in a few minutes" in e.value.user_message
    assert "JSON" not in e.value.user_message and "Error" not in e.value.user_message
    detail = str(e.value)
    assert f"{MAIN}: HTTP 502" in detail and f"{FR}: sent a web page" in detail and f"{RU}: no answer in 45s" in detail
    assert any("Overpass lookup failed" in r.message and MAIN in r.message for r in caplog.records)


def test_overpass_stops_starting_attempts_after_the_deadline(overpass, monkeypatch):
    monkeypatch.setattr(sources, "OVERPASS_DEADLINE_S", 0)
    overpass.replies = {}
    with pytest.raises(sources.SourceBusy) as e:
        sources._overpass_fetch("q")
    assert overpass.calls == [] and "in time" in str(e.value)


def test_unavailable_osm_data_carries_a_readable_note_for_both_sections(overpass):
    overpass.replies = {MAIN: BUSY(), FR: HTML_ERROR(), RU: BUSY()}
    for fn in (sources.amenities, sources.environment):
        r = fn(40.0, -105.0)
        assert r["status"] == "unavailable" and r["data"] is None
        assert r["note"].startswith("OpenStreetMap's free servers are busy or down right now")
        assert "JSONDecodeError" not in r["note"]


def test_a_failed_osm_lookup_is_not_repeated_for_the_second_section(overpass):
    overpass.replies = {MAIN: [BUSY()] * 20, FR: [HTML_ERROR()] * 20, RU: [BUSY()] * 20}
    sources.amenities(40.0, -105.0)
    first = len(overpass.calls)
    assert first > 0
    sources.environment(40.0, -105.0)                      # the same query: must fail fast without new requests
    sources.amenities(40.0, -105.0)
    assert len(overpass.calls) == first
    sources.environment(41.0, -106.0)                      # a different place is not blocked
    assert len(overpass.calls) > first
    # after the memory window the same place is tried again
    n = len(overpass.calls)
    key = "40.0000,-105.0000"
    t, err = sources._osm_failed[key]
    sources._osm_failed[key] = (t - sources.OVERPASS_FAILURE_MEMORY_S - 1, err)
    sources.amenities(40.0, -105.0)
    assert len(overpass.calls) > n


def test_osm_success_is_parsed_and_cached(overpass):
    overpass.replies = {MAIN: _json([GROCERY])}
    am = sources.amenities(40.0, -105.0)
    assert am["status"] == "ok" and am["data"]["grocery"]["nearest"] == "Test Market" and 0.1 < am["data"]["grocery"]["nearest_km"] < 0.12
    env = sources.environment(40.0, -105.0)
    assert env["status"] == "ok" and env["data"]["major road"]["nearest_km"] is None
    n = len(overpass.calls)
    sources.amenities(40.0, -105.0)
    assert len(overpass.calls) == n                         # served from the 30-day cache
    assert sources._osm_failed == {}


def test_a_later_success_is_not_blocked_by_an_earlier_failure_of_another_place(overpass):
    overpass.replies = {MAIN: [BUSY(), BUSY()], FR: [HTML_ERROR()], RU: [BUSY(), BUSY()]}   # down on both passes
    assert sources.amenities(40.0, -105.0)["status"] == "unavailable"
    overpass.replies[MAIN] = _json([GROCERY])
    assert sources.amenities(41.0, -106.0)["status"] == "ok"
