"""Display units. Distances are stored, cached and scored in km; everything shown to users is in US units.

Keep fmt_dist() in sync with dist() in frontend/src/lib/utils.ts.
"""
from __future__ import annotations

import re

KM_PER_MI = 1.609344
FT_PER_MI = 5280


def km_to_mi(km: float) -> float:
    return km / KM_PER_MI


def fmt_dist(km: float | None, decimals: int = 1) -> str:
    """km -> '0.4 mi', or feet rounded to 50 under 0.1 mi ('300 ft')."""
    if km is None:
        return "—"
    mi = km_to_mi(km)
    if mi < 0.1:
        return f"{max(50, round(mi * FT_PER_MI / 50) * 50)} ft"
    return f"{mi:.{decimals}f} mi"


_KM_TEXT = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)\s?(?:km|kilomet(?:er|re)s?)\b", re.I)


def km_text_to_imperial(text: str) -> str:
    """Rewrite '0.75 km' / '2 kilometers' in free text (AI briefs saved before the switch to miles)."""
    return _KM_TEXT.sub(lambda m: fmt_dist(float(m.group(1))), text)
