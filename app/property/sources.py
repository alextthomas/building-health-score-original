"""Public-data adapters (all free; no personal data sent - only the address/coordinates being researched).

Every adapter returns an envelope:
  {"status": "ok"|"unavailable", "data": ..., "source": name, "url": human-facing source link,
   "retrieved_at": iso, "note": optional caveat}
Failures never raise - the report degrades gracefully.
"""
from __future__ import annotations

import logging
import math
import os
import re
import time
from datetime import datetime
from urllib.parse import urlparse

import httpx

from app.property import cache

UA = {"User-Agent": "BuildingHealthScorePoC/0.1"}  # generic client name, no personal info
TIMEOUT = 45
FBI_KEY = os.getenv("FBI_API_KEY", "DEMO_KEY")


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _env(status, data, source, url, note=None):
    return {"status": status, "data": data, "source": source, "url": url, "retrieved_at": _now(), "note": note}


class RateLimited(RuntimeError):
    pass


log = logging.getLogger("bhs.sources")


class SourceBusy(RuntimeError):
    """A public data service is overloaded or down. `user_message` is written for people; str(e) has the technical detail."""

    def __init__(self, user_message: str, detail: str = ""):
        super().__init__(detail or user_message)
        self.user_message = user_message


def _get(url, params=None, method="GET", data=None, retries=2):
    last = None
    for attempt in range(retries + 1):
        try:
            r = httpx.request(method, url, params=params, data=data, headers=UA, timeout=TIMEOUT, follow_redirects=True)
            if r.status_code == 429:
                raise RateLimited("rate limited by the data provider - try again later")
            if r.status_code in (502, 503, 504):
                raise httpx.HTTPStatusError(f"{r.status_code}", request=r.request, response=r)
            r.raise_for_status()
            return r.json()
        except (httpx.TimeoutException, httpx.HTTPStatusError, httpx.TransportError) as e:
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise last


def _cached(source: str, key: str, fn, ttl_s: float = 30 * 86400):
    """Run fn() with disk caching; on network failure fall back to any (even stale) cached value."""
    hit = cache.get(source, key, ttl_s)
    if hit is not None:
        return hit
    try:
        val = fn()
        if val.get("status") == "ok":
            cache.put(source, key, val)
        return val
    except Exception as e:  # noqa: BLE001
        stale = cache.get(source, key, ttl_s=None)
        if stale is not None:
            return {**stale, "note": (stale.get("note") or "") + " (cached copy - source offline)"}
        note = getattr(e, "user_message", None) or f"{type(e).__name__}: {str(e)[:160]}"
        return _env("unavailable", None, source, "", note)


def haversine_km(lat1, lon1, lat2, lon2) -> float:
    R = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


# ---------------------------------------------------------------- geocode
def geocode(address: str) -> dict:
    def run():
        j = _get("https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress",
                 {"address": address, "benchmark": "Public_AR_Current", "vintage": "Current_Current", "format": "json"})
        m = (j.get("result", {}).get("addressMatches") or [])
        if not m:
            return _env("unavailable", None, "US Census Geocoder", "https://geocoding.geo.census.gov/", "No address match")
        m = m[0]
        g = m.get("geographies", {})
        tract = (g.get("Census Tracts") or [{}])[0]
        county = (g.get("Counties") or [{}])[0]
        comp = m.get("addressComponents", {})
        return _env("ok", {
            "matched_address": m["matchedAddress"], "lat": m["coordinates"]["y"], "lon": m["coordinates"]["x"],
            "city": comp.get("city", ""), "state": comp.get("state", ""), "zip": comp.get("zip", ""),
            "tract_geoid": tract.get("GEOID"), "county_name": county.get("NAME"), "county_geoid": county.get("GEOID"),
        }, "US Census Geocoder", "https://geocoding.geo.census.gov/")
    return _cached("geocode", address.strip().lower(), run, ttl_s=365 * 86400)


# ---------------------------------------------------------------- FEMA flood zone
def flood_zone(lat: float, lon: float) -> dict:
    def run():
        j = _get("https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query", {
            "geometry": f"{lon},{lat}", "geometryType": "esriGeometryPoint", "inSR": 4326,
            "spatialRel": "esriSpatialRelIntersects", "outFields": "FLD_ZONE,ZONE_SUBTY,SFHA_TF,STATIC_BFE",
            "returnGeometry": "false", "f": "json"})
        if "error" in j:
            raise RuntimeError(str(j["error"])[:200])
        feats = j.get("features") or []
        if not feats:
            return _env("ok", {"zone": None, "sfha": False, "subtype": "Not mapped in NFHL"}, "FEMA National Flood Hazard Layer",
                        "https://msc.fema.gov/portal/home", "Area not covered by digital flood maps")
        a = feats[0]["attributes"]
        return _env("ok", {"zone": a.get("FLD_ZONE"), "subtype": a.get("ZONE_SUBTY"), "sfha": a.get("SFHA_TF") == "T",
                           "bfe": a.get("STATIC_BFE")}, "FEMA National Flood Hazard Layer", "https://msc.fema.gov/portal/home")
    return _cached("flood", f"{lat:.5f},{lon:.5f}", run)


# ---------------------------------------------------------------- FEMA National Risk Index
NRI_HAZARDS = {
    "CFLD": "Coastal flooding", "IFLD": "Inland flooding", "HRCN": "Hurricane", "WFIR": "Wildfire",
    "ERQK": "Earthquake", "TRND": "Tornado", "HAIL": "Hail", "HWAV": "Heat wave", "SWND": "Strong wind",
    "WNTW": "Winter weather", "LNDS": "Landslide", "LTNG": "Lightning", "DRGT": "Drought",
    "ISTM": "Ice storm", "CWAV": "Cold wave", "TSUN": "Tsunami", "VLCN": "Volcanic activity", "AVLN": "Avalanche",
}
NRI_URL = ("https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/"
           "National_Risk_Index_Census_Tracts/FeatureServer/0/query")


def nri(lat: float, lon: float) -> dict:
    def run():
        fields = ["TRACTFIPS", "RISK_SCORE", "RISK_RATNG", "EAL_RATNG", "RESL_RATNG"] + [f"{h}_RISKR" for h in NRI_HAZARDS]
        j = _get(NRI_URL, {"geometry": f"{lon},{lat}", "geometryType": "esriGeometryPoint", "inSR": 4326,
                           "spatialRel": "esriSpatialRelIntersects", "outFields": ",".join(fields),
                           "returnGeometry": "false", "f": "json"})
        if "error" in j:
            raise RuntimeError(str(j["error"])[:200])
        feats = j.get("features") or []
        if not feats:
            return _env("unavailable", None, "FEMA National Risk Index", "https://hazards.fema.gov/nri/", "No tract found")
        a = feats[0]["attributes"]
        hazards = {name: a.get(f"{code}_RISKR") for code, name in NRI_HAZARDS.items()}
        return _env("ok", {"tract": a.get("TRACTFIPS"), "overall_score": a.get("RISK_SCORE"), "overall_rating": a.get("RISK_RATNG"),
                           "expected_loss_rating": a.get("EAL_RATNG"), "resilience_rating": a.get("RESL_RATNG"), "hazards": hazards},
                    "FEMA National Risk Index", "https://hazards.fema.gov/nri/")
    return _cached("nri", f"{lat:.4f},{lon:.4f}", run)


# ---------------------------------------------------------------- FBI crime (agency level)
FBI = "https://api.usa.gov/crime/fbi/cde"          # official api.data.gov gateway (needs a key)
CDE = "https://cde.ucr.cjis.gov/LATEST"            # backend of the CDE website itself; same JSON, no key


def _fbi_endpoints() -> list[tuple[str, dict]]:
    """Endpoints to try in order. DEMO_KEY is capped at ~10 requests/hour, which a single
    report (agency list + violent + property) nearly exhausts, so without a real key we go
    to the CDE website backend first and only use DEMO_KEY as a last resort."""
    if FBI_KEY and FBI_KEY != "DEMO_KEY":
        return [(FBI, {"API_KEY": FBI_KEY}), (CDE, {})]
    return [(CDE, {}), (FBI, {"API_KEY": "DEMO_KEY"})]


def _fbi_get(path: str, params: dict | None = None) -> dict:
    last: Exception | None = None
    for base, auth in _fbi_endpoints():
        try:
            return _get(f"{base}{path}", {**(params or {}), **auth})
        except (RateLimited, httpx.HTTPError, ValueError) as e:  # ValueError: non-JSON (e.g. an HTML error page)
            last = e
    raise last  # type: ignore[misc]


def _agencies(state: str) -> dict:
    def run():
        j = _fbi_get(f"/agency/byStateAbbr/{state}")
        return _env("ok", [a for county in j.values() for a in county], "FBI Crime Data Explorer", "https://cde.ucr.cjis.gov/")
    return _cached("fbi_agencies", state, run, ttl_s=90 * 86400)


def pick_agency(agencies: list[dict], city: str, lat: float, lon: float) -> dict | None:
    """Prefer the city police department whose name contains the city; else nearest city/county agency."""
    city_l = (city or "").lower().strip()
    if city_l:
        exact = [a for a in agencies if a.get("agency_type_name") == "City"
                 and re.search(rf"\b{re.escape(city_l)}\b", a.get("agency_name", "").lower())
                 and "university" not in a.get("agency_name", "").lower()]
        if exact:
            return min(exact, key=lambda a: len(a["agency_name"]))
    near = [a for a in agencies if a.get("agency_type_name") in ("City", "County") and a.get("latitude") and a.get("longitude")]
    if not near:
        return None
    return min(near, key=lambda a: haversine_km(lat, lon, a["latitude"], a["longitude"]))


def _annual(series: dict | None) -> float | None:
    if not series:
        return None
    vals = [v for v in series.values() if v is not None]
    return round(sum(vals) * 12 / len(vals), 1) if vals else None  # annualize (handles missing months)


def crime(state: str, city: str, lat: float, lon: float) -> dict:
    def run():
        agl = _agencies(state)
        if agl["status"] != "ok":
            return agl  # e.g. rate limited - surface the real reason
        ag = pick_agency(agl["data"], city, lat, lon)
        if not ag:
            return _env("unavailable", None, "FBI Crime Data Explorer", "https://cde.ucr.cjis.gov/", "No reporting agency found")
        out = {"agency": ag["agency_name"], "agency_type": ag["agency_type_name"], "ori": ag["ori"]}
        year = datetime.now().year - 2  # most recent fully published year; minimizes calls (demo key: 30/hr)
        for kind in ("violent-crime", "property-crime"):
            j = _fbi_get(f"/summarized/agency/{ag['ori']}/{kind}", {"from": f"01-{year}", "to": f"12-{year}"})
            rates = j.get("offenses", {}).get("rates", {})
            sname = _state_name(j)
            out[kind.replace("-", "_")] = {
                "local": _annual(next((v for k, v in rates.items() if k.endswith(" Offenses") and k not in
                                       (f"{sname} Offenses", "United States Offenses")), None)),
                "state": _annual(rates.get(f"{sname} Offenses")),
                "us": _annual(rates.get("United States Offenses")),
            }
            out["state_name"] = sname
        out["year"] = year
        if out["violent_crime"]["local"] is None and out["property_crime"]["local"] is None:
            return _env("unavailable", out, "FBI Crime Data Explorer", "https://cde.ucr.cjis.gov/",
                        f"{ag['agency_name']} did not report {year} data to the FBI")
        return _env("ok", out, "FBI Crime Data Explorer", "https://cde.ucr.cjis.gov/",
                    "Reported offenses per 100,000 residents for the local reporting agency (city/county level, not block level). "
                    "Rates use resident population, so tourist and commercial centers can appear elevated.")
    return _cached("crime", f"{state}|{city.lower()}|{lat:.2f},{lon:.2f}", run)


def _state_name(j: dict) -> str:
    pops = (j.get("populations") or {}).get("population") or {}
    return next((k for k in pops if k != "United States"), "")


# ---------------------------------------------------------------- schools (NCES)
NCES = "https://nces.ed.gov/opengis/rest/services/K12_School_Locations/EDGE_GEOCODE_PUBLICSCH_2425/MapServer/0/query"


def school_level(name: str) -> str:
    n = name.lower()
    if re.search(r"early childhood|pre-?k\b|preschool|head start", n):
        return "preschool"
    if re.search(r"\bmiddle\b|junior high|\bjr\.? high\b|\bms\b|intermediate|\b6-8\b", n):
        return "middle"
    if re.search(r"\bhigh\b|\bhs\b|senior high|secondary|\b9-12\b|early college", n):
        return "high"
    if re.search(r"elementary|\bel\b|\belem\b|\bprimary\b|\bes\b|\bk-5\b|\bk-6\b|kindergarten", n):
        return "elementary"
    if re.search(r"k-8|k-12|ece-8|academy|charter|school", n):
        return "combined/other"
    return "other"


def schools(lat: float, lon: float, radius_km: float = 10.0) -> dict:
    def run():
        d = radius_km / 111.0
        dl = d / max(0.2, math.cos(math.radians(lat)))
        j = _get(NCES, {"geometry": f"{lon - dl},{lat - d},{lon + dl},{lat + d}", "geometryType": "esriGeometryEnvelope",
                        "inSR": 4326, "outFields": "NAME,NCESSCH,STREET,CITY,LAT,LON", "returnGeometry": "false",
                        "f": "json", "resultRecordCount": 200})
        if "error" in j:
            raise RuntimeError(str(j["error"])[:200])
        rows = []
        for f in j.get("features") or []:
            a = f["attributes"]
            km = haversine_km(lat, lon, a["LAT"], a["LON"])
            if km <= radius_km:
                rows.append({"name": a["NAME"], "level": school_level(a["NAME"]), "km": round(km, 2),
                             "address": f"{a.get('STREET', '')}, {a.get('CITY', '')}", "lat": a["LAT"], "lon": a["LON"]})
        rows.sort(key=lambda r: r["km"])
        return _env("ok", rows, "NCES EDGE public school locations (2024-25)", "https://nces.ed.gov/programs/edge/",
                    "Nearest public schools by distance; attendance zones and quality ratings are not included "
                    "(production: licensed school-ratings data). Level inferred from school name.")
    return _cached("schools_v2", f"{lat:.4f},{lon:.4f}|{radius_km}", run)


# ---------------------------------------------------------------- OpenStreetMap (amenities + environment)
# (selector, walk radius m, drive radius m). Search the walk radius first (keeps dense-city queries small),
# then widen to a short drive only for categories with nothing nearby (suburban/rural buyers drive to errands).
# Tags include common US variants (e.g. CVS/Walgreens are often shop=chemist; urgent care is healthcare=*).
AMENITY_CATS = {
    "grocery": ('nwr["shop"~"^(supermarket|grocery|greengrocer|wholesale)$"]', 1500, 8000),
    "pharmacy": ('nwr["amenity"="pharmacy"];nwr["shop"="chemist"];nwr["healthcare"="pharmacy"]', 1500, 8000),
    "healthcare": ('nwr["amenity"~"^(hospital|clinic|doctors)$"];nwr["healthcare"~"^(hospital|clinic|doctor|centre)$"]', 2000, 12000),
    "park": ('nwr["leisure"~"^(park|playground|nature_reserve)$"]', 1500, 5000),
    "transit": ('nwr["highway"="bus_stop"];nwr["railway"~"^(station|tram_stop|halt)$"]', 1000, 1000),
    "dining": ('nwr["amenity"~"^(restaurant|cafe|fast_food)$"]', 1500, 5000),
    "fitness": ('nwr["leisure"~"^(fitness_centre|sports_centre)$"]', 2000, 8000),
    "library": ('nwr["amenity"="library"]', 2000, 12000),
}
ENV_CATS = {
    "major road": ('way["highway"~"^(motorway|trunk)$"]', 600),
    "railway": ('way["railway"="rail"]', 600),
    "airport": ('nwr["aeroway"="aerodrome"]["aerodrome:type"!="private"]', 6000),
    "industrial area": ('way["landuse"="industrial"]', 500),
    "landfill": ('nwr["landuse"="landfill"]', 2000),
    "power plant": ('nwr["power"="plant"]', 2000),
}


# Public Overpass servers in the order we try them, with how many seconds to wait for each answer.
# overpass-api.de is the main instance. When it is busy it can queue a query for most of a minute (we measured 52 s),
# so it gets the longest wait. The others answered the same query with identical results in 2 s and 14 s.
# Mirrors come and go: overpass.kumi.systems and overpass.private.coffee currently answer with an HTML error page
# ("open64 ... osm3s_osm_base: No such file"), so they are not listed. Re-check this list if lookups start failing.
OVERPASS_ENDPOINTS = (
    ("https://overpass-api.de/api/interpreter", 90),
    ("https://overpass.openstreetmap.fr/api/interpreter", 45),
    ("https://maps.mail.ru/osm/tools/overpass/api/interpreter", 45),
)
OVERPASS_DEADLINE_S = 120          # stop starting new attempts after this long in total
OVERPASS_ROUNDS = 2                # a second pass over servers that were only busy (not broken)
OVERPASS_FAILURE_MEMORY_S = 30     # after a failed lookup, don't repeat the same query for this long
_osm_failed: dict[str, tuple[float, "SourceBusy"]] = {}


class _Busy(Exception):
    """Worth trying again or trying another server (overloaded, timed out, rate limited)."""


class _Broken(Exception):
    """This server returns something unusable (error page, wrong format); skip it for this lookup."""


def _overpass_post(url: str, query: str, wait: float) -> dict:
    try:
        r = httpx.post(url, data={"data": query}, headers=UA, timeout=wait, follow_redirects=True)
    except httpx.TimeoutException:
        raise _Busy(f"no answer in {wait:.0f}s") from None
    except httpx.TransportError as e:
        raise _Busy(type(e).__name__) from None
    if r.status_code in (429, 502, 503, 504):
        raise _Busy(f"HTTP {r.status_code}")
    if r.status_code >= 400:
        raise _Broken(f"HTTP {r.status_code}")
    try:
        j = r.json()
    except ValueError:
        # some mirrors answer 200 with an HTML error page instead of data
        raise _Broken("sent a web page instead of data") from None
    remark = str(j.get("remark") or "")
    if "runtime error" in remark.lower():
        raise _Busy(remark[:80])  # Overpass ran out of time or memory, so the result may be incomplete
    if not isinstance(j.get("elements"), list):
        raise _Broken("reply had no 'elements'")
    return j


def _overpass_fetch(query: str) -> dict:
    """Ask the public Overpass servers in turn; raise SourceBusy with a plain-language message if none answers."""
    deadline = time.monotonic() + OVERPASS_DEADLINE_S
    skip: set[str] = set()
    why: dict[str, str] = {}
    for rnd in range(OVERPASS_ROUNDS):
        tried = False
        for url, wait in OVERPASS_ENDPOINTS:
            host = urlparse(url).netloc
            left = deadline - time.monotonic()
            if url in skip or left < 5:
                continue
            tried = True
            try:
                j = _overpass_post(url, query, min(wait, left))
                if url != OVERPASS_ENDPOINTS[0][0]:
                    log.info("Overpass lookup served by %s after: %s", host, why or "main server skipped")
                return j
            except _Busy as e:
                why[host] = str(e)
            except _Broken as e:
                why[host] = str(e)
                skip.add(url)
        if not tried or rnd == OVERPASS_ROUNDS - 1:
            break
        time.sleep(3)
    detail = "; ".join(f"{h}: {w}" for h, w in why.items()) or "no server could be tried in time"
    log.warning("Overpass lookup failed (%s)", detail)
    raise SourceBusy("OpenStreetMap's free servers are busy or down right now. Try again in a few minutes.", detail)




def _overpass(lat, lon, cats: dict) -> dict:
    parts = []
    for cat, (sel, r) in cats.items():
        for s in sel.split(";"):
            parts.append(f'{s}(around:{r},{lat},{lon});')
    q = f"[out:json][timeout:90];({''.join(parts)});out center tags 6000;"
    j = _overpass_fetch(q)
    found: dict[str, list] = {c: [] for c in cats}
    for e in j.get("elements", []):
        t = e.get("tags", {})
        la = e.get("lat") or (e.get("center") or {}).get("lat")
        lo = e.get("lon") or (e.get("center") or {}).get("lon")
        if la is None:
            continue
        for cat, (sel, r) in cats.items():
            if _matches(t, sel):
                km = haversine_km(lat, lon, la, lo)
                if km * 1000 <= r * 1.05:
                    found[cat].append({"name": t.get("name") or t.get("ref") or cat, "km": round(km, 2), "lat": la, "lon": lo})
                break
    for cat in found:
        found[cat].sort(key=lambda x: x["km"])
    return found


def _matches(tags: dict, selector: str) -> bool:
    for sel in selector.split(";"):
        ok = True
        for k, op, v in re.findall(r'\["([^"]+)"(!=|~|=)"([^"]+)"\]', sel):
            tv = tags.get(k)
            if op == "=" and tv != v or op == "~" and (tv is None or not re.search(v, tv)) or op == "!=" and tv == v:
                ok = False
                break
        if ok:
            return True
    return False


def _osm(lat: float, lon: float) -> dict:
    """Pass 1: walk radii for amenities + environment in one query. Pass 2: drive radii only for empty categories."""
    def run():
        walk = {c: (sel, w) for c, (sel, w, _) in AMENITY_CATS.items()}
        f = _overpass(lat, lon, {**walk, **ENV_CATS})
        radius = {c: w / 1000 for c, (_, w, _) in AMENITY_CATS.items()}
        widen = {c: (sel, d) for c, (sel, w, d) in AMENITY_CATS.items() if not f.get(c) and d > w}
        if widen:
            f.update({c: v for c, v in _overpass(lat, lon, widen).items()})
            radius.update({c: d / 1000 for c, (_, d) in widen.items()})
        f["_radius_km"] = radius
        return _env("ok", f, "OpenStreetMap (Overpass API)", "https://www.openstreetmap.org/copyright")
    key = f"{lat:.4f},{lon:.4f}"

    def guarded():
        # Errands and Noise & environment share this one query. If it just failed, don't send it again for the
        # second section (or for a quick re-open of the same report): fail fast with the same message.
        now = time.monotonic()
        for k in [k for k, (t, _) in _osm_failed.items() if now - t > OVERPASS_FAILURE_MEMORY_S]:
            del _osm_failed[k]
        recent = _osm_failed.get(key)
        if recent:
            raise SourceBusy(recent[1].user_message, str(recent[1]))
        try:
            return run()
        except SourceBusy as e:
            _osm_failed[key] = (time.monotonic(), e)
            raise

    return _cached("osm_v2", key, guarded)  # v2: drive-distance radii + extra tags


def amenities(lat: float, lon: float) -> dict:
    o = _osm(lat, lon)
    if o["status"] != "ok":
        return o
    radius = o["data"].get("_radius_km", {})
    data = {c: {"count": len(v), "nearest_km": v[0]["km"] if v else None, "nearest": v[0]["name"] if v else None,
                "radius_km": radius.get(c, AMENITY_CATS[c][1] / 1000), "points": v[:25]}
            for c, v in o["data"].items() if c in AMENITY_CATS}
    return {**o, "data": data, "note": "Straight-line distances. Community-mapped; coverage varies by area. © OpenStreetMap contributors (ODbL)."}


def environment(lat: float, lon: float) -> dict:
    o = _osm(lat, lon)
    if o["status"] != "ok":
        return o
    data = {c: {"nearest_km": v[0]["km"] if v else None, "nearest": v[0]["name"] if v else None,
                "radius_km": ENV_CATS[c][1] / 1000} for c, v in o["data"].items() if c in ENV_CATS}
    return {**o, "data": data, "note": "Proximity to noise/environmental sources. © OpenStreetMap contributors (ODbL)."}


# ---------------------------------------------------------------- housing context (Census ACS via Census Reporter)
def housing(tract_geoid: str | None, county_geoid: str | None) -> dict:
    """Housing-stock facts only (value, rent, tenure, age). Deliberately NO demographic tables (Fair Housing)."""
    def fetch(geo):
        j = _get("https://api.censusreporter.org/1.0/data/show/latest",
                 {"table_ids": "B25077,B25064,B25003,B25035", "geo_ids": geo})
        d = j.get("data", {}).get(geo, {})
        est = lambda t, c: (d.get(t, {}).get("estimate") or {}).get(c)  # noqa: E731
        tot, own = est("B25003", "B25003001"), est("B25003", "B25003002")
        return {"median_home_value": est("B25077", "B25077001"), "median_gross_rent": est("B25064", "B25064001"),
                "owner_occupied_pct": round(own / tot * 100, 1) if tot and own is not None else None,
                "median_year_built": est("B25035", "B25035001"), "release": j.get("release", {}).get("name")}

    def run():
        geos = [(f"14000US{tract_geoid}", "census tract")] if tract_geoid else []
        if county_geoid:
            geos.append((f"05000US{county_geoid}", "county"))
        for geo, level in geos:
            d = fetch(geo)
            if d["median_home_value"] or d["median_gross_rent"]:
                d["geography"] = level
                return _env("ok", d, "US Census ACS 5-year (via Census Reporter)", "https://censusreporter.org/")
        return _env("unavailable", None, "US Census ACS 5-year (via Census Reporter)", "https://censusreporter.org/", "No estimates")
    return _cached("housing", f"{tract_geoid}|{county_geoid}", run)
