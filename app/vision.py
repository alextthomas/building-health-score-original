"""Building photo analysis with a local vision-language model (qwen2.5vl via Ollama)."""
from __future__ import annotations

from pathlib import Path

from app import llm

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp"}

SYSTEM = """You are a building-envelope inspector reviewing a photo for a condominium lender.
Assess only what is visible. Be conservative: if a component is not visible, return null for it.
Return strictly valid JSON."""

USER = """Rate the visible condition of this building photo.

Rating anchors (use the full scale):
5 = excellent: new or recently renovated, clean, no visible defects
4 = good: well maintained, minor wear only
3 = fair: normal aging, some weathering, no clear damage
2 = poor: visible damage (cracks, stains, missing/worn material) needing repair soon
1 = critical: severe deterioration, e.g. spalling concrete, exposed or rusted rebar, failing roof

Return JSON with exactly these keys:
{"view": one word from [roof, facade, balcony, closeup, aerial],
 "roof_condition": integer 1-5 or null if no roof is visible,
 "facade_condition": integer 1-5 or null if no walls/structure are visible,
 "observations": up to 4 short phrases describing ONLY things clearly visible,
 "confidence": one word from [low, medium, high]}"""

VIEWS = ("roof", "facade", "balcony", "closeup", "aerial")


def photos_in(folder: Path) -> list[Path]:
    d = folder / "photos"
    return sorted(p for p in d.iterdir() if p.suffix.lower() in IMG_EXT) if d.exists() else []


def analyze_photo(path: Path) -> dict:
    r = llm.vision_json(SYSTEM, USER, path)
    def score(v):
        try:
            v = float(v)
            return max(1.0, min(5.0, v))
        except (TypeError, ValueError):
            return None
    raw_view = str(r.get("view", "")).lower()
    view = next((v for v in VIEWS if v in raw_view), "other")
    return {"photo": path.name, "view": view,
            "roof_condition": score(r.get("roof_condition")), "facade_condition": score(r.get("facade_condition")),
            "observations": [str(o) for o in (r.get("observations") or [])][:6], "confidence": r.get("confidence", "medium")}


def aggregate(results: list[dict]) -> dict | None:
    if not results:
        return None
    def worst_mean(key):
        vals = [r[key] for r in results if r.get(key) is not None]
        if not vals:
            return None
        # weight toward the worst observation - lenders care about the weakest component
        return round(0.5 * min(vals) + 0.5 * sum(vals) / len(vals), 1)
    return {"roof_condition": worst_mean("roof_condition"), "facade_condition": worst_mean("facade_condition"),
            "photos": results}
