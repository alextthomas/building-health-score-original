"""
Find mortgage lenders active in a county using public HMDA data (CFPB / FFIEC). No API key.

Imported from the mortgage-agent project (engine/lenders.py), ported to httpx and the app's disk
cache, with county codes from the bundled counties.json instead of the addfips package.

Endpoints (formats checked against live responses):
  /v2/data-browser-api/view/filers?years=2025&counties=45045
      -> {"institutions":[{"lei","name","count","period"}...]}
  /v2/data-browser-api/view/aggregations?years=2025&counties=45045&leis=..&actions_taken=1,3&loan_purposes=1[&loan_types=2]
      -> {"aggregations":[{"count","sum","actions_taken"}...]}

Ranking = home-purchase loans originated in that county for the borrower's loan type, with the
denial rate shown. HMDA is published once a year, so this is "who actually lends here", not live
rate quotes.
"""
from __future__ import annotations

import concurrent.futures as cf
import functools
import json
import os
import re
from pathlib import Path

import httpx

from app.property import cache

API = "https://ffiec.cfpb.gov/v2/data-browser-api/view"
UA = {"User-Agent": "BuildingHealthScorePoC/0.1"}
DEFAULT_YEAR = int(os.getenv("HMDA_YEAR", "2025"))
LOAN_TYPES = {"conventional": "1", "jumbo": "1", "fha": "2", "va": "3", "usda": "4"}
NMLS_SEARCH = "https://www.nmlsconsumeraccess.org/"
COUNTIES_FILE = Path(__file__).with_name("counties.json")
_CACHE_TTL = 30 * 86400


class LenderLookupError(ValueError):
    """Bad state/county input (shown to the user)."""


# ---------------------------------------------------------------- counties

@functools.lru_cache(maxsize=1)
def _counties() -> dict[str, list[list[str]]]:
    return json.loads(COUNTIES_FILE.read_text(encoding="utf-8"))["states"]


def counties(state: str) -> list[dict]:
    """[{fips, name}] for a two-letter state code, sorted by name."""
    rows = _counties().get((state or "").upper())
    if rows is None:
        raise LenderLookupError(f"Unknown state code: {state!r}")
    return [{"fips": f, "name": n} for f, n in rows]


_SUFFIX = re.compile(r"\s+(county|parish|borough|census area|city and borough|municipality|municipio|planning region)$")


def _norm(name: str) -> str:
    n = re.sub(r"[^a-z ]", "", name.lower().replace("saint ", "st ").replace("st. ", "st ")).strip()
    return _SUFFIX.sub("", re.sub(r"\s+", " ", n))


def county_fips(state: str, county: str) -> str | None:
    """('SC', 'Greenville') or ('SC', 'Greenville County') or ('SC', '45045') -> '45045'."""
    rows = counties(state)
    c = (county or "").strip()
    if re.fullmatch(r"\d{5}", c):
        return c if any(r["fips"] == c for r in rows) else None
    want = _norm(c)
    exact = [r for r in rows if _norm(r["name"]) == want]
    if exact:
        # "Baltimore" matches both Baltimore County and Baltimore city; prefer the county
        return next((r["fips"] for r in exact if r["name"].lower().endswith("county")), exact[0]["fips"])
    return None


def county_name(fips: str) -> str | None:
    for st, rows in _counties().items():
        for f, n in rows:
            if f == fips:
                return f"{n}, {st}"
    return None


# ---------------------------------------------------------------- HMDA

def _get(endpoint: str, params: dict) -> dict:
    key = endpoint + "?" + "&".join(f"{k}={v}" for k, v in sorted(params.items()))
    hit = cache.get("hmda", key, _CACHE_TTL)
    if hit is not None:
        return hit
    r = httpx.get(f"{API}/{endpoint}", params=params, headers=UA, timeout=30)
    r.raise_for_status()
    data = r.json()
    cache.put("hmda", key, data)
    return data


def _lender_stats(year: int, geo: dict, lei: str, loan_type: str) -> dict:
    # The aggregations API allows at most two filter criteria per call, so purchase outcomes and
    # program volume are separate calls:
    #   outcome x purpose   -> home-purchase loans made / denied (all loan types)
    #   purpose x loan type -> home-purchase applications for this program (all outcomes)
    base = {"years": year, **geo, "leis": lei}
    aggs = _get("aggregations", {**base, "actions_taken": "1,3", "loan_purposes": "1"}).get("aggregations", [])
    orig = next((a for a in aggs if str(a.get("actions_taken")) == "1"), {"count": 0, "sum": 0})
    den = next((a for a in aggs if str(a.get("actions_taken")) == "3"), {"count": 0})
    prog = _get("aggregations", {**base, "loan_purposes": "1", "loan_types": loan_type}).get("aggregations", [])
    decided = orig["count"] + den["count"]
    return {
        "program_applications": sum(a.get("count", 0) for a in prog),
        "purchase_loans": orig["count"],
        "avg_loan": round(orig["sum"] / orig["count"]) if orig["count"] else None,
        "denial_rate": round(den["count"] / decided, 3) if decided else None,
    }


def find_lenders(state: str, county: str | None = None, program: str = "conventional",
                 year: int = DEFAULT_YEAR, top: int = 10, candidates: int = 30) -> dict:
    """Top lenders for home purchases in a county (name or 5-digit FIPS), or a whole state."""
    state = (state or "").upper()
    counties(state)  # validates the state code
    if county:
        fips = county_fips(state, county)
        if not fips:
            raise LenderLookupError(f"Couldn't find {county} in {state}.")
        geo, area = {"counties": fips}, county_name(fips)
    else:
        geo, area = {"states": state}, state
    if program not in LOAN_TYPES:
        raise LenderLookupError(f"Unknown loan program: {program!r}")
    top = max(1, min(int(top), 25))

    def filers_for(g: dict) -> list:
        try:
            return _get("filers", {"years": year, **g}).get("institutions", [])
        except httpx.HTTPStatusError as e:
            if e.response.status_code == 404:  # area not in the data browser (e.g. CT planning regions)
                return []
            raise

    scope_note = None
    try:
        filers = filers_for(geo)
        if not filers and "counties" in geo:
            geo, area = {"states": state}, f"{state} (statewide)"
            scope_note = "HMDA has no county-level data for this county, so these are statewide lenders."
            filers = filers_for(geo)
    except httpx.HTTPStatusError:
        if year > DEFAULT_YEAR - 2:  # newest year may not be published yet
            return find_lenders(state, county, program, year - 1, top, candidates)
        raise
    filers = sorted(filers, key=lambda f: f.get("count", 0), reverse=True)[:candidates]
    loan_type = LOAN_TYPES[program]

    with cf.ThreadPoolExecutor(max_workers=6) as ex:
        stats = list(ex.map(lambda f: _lender_stats(year, geo, f["lei"], loan_type), filers))

    rows = [{"name": f["name"], "lei": f["lei"], **s, "verify_license": NMLS_SEARCH}
            for f, s in zip(filers, stats) if s["program_applications"] > 0 and s["purchase_loans"] > 0]
    rows.sort(key=lambda r: (r["program_applications"], r["purchase_loans"]), reverse=True)
    return {
        "year": year, "area": area, "program": program,
        "source": "HMDA public data via ffiec.cfpb.gov",
        "fields": {
            "program_applications": f"{program.upper() if program in ('fha', 'va', 'usda') else program.title()} "
                                    "home-purchase applications (ranking)",
            "purchase_loans": "Home-purchase loans made, all loan types",
            "denial_rate": "Home-purchase denial rate, all loan types",
        },
        "lenders": rows[:top],
        "scope_note": scope_note,
        "note": "Volume shows who lends here; it isn't a rate quote. Get Loan Estimates from 3 or more lenders "
                "and check each loan officer on NMLS Consumer Access.",
    }
