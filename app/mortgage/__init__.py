"""Home financing: pre-approval engine, HMDA lender finder and the Gemini assistant.

Imported from the mortgage-agent project; see underwriting.py for the lending math.
"""
from __future__ import annotations

import math


def finite(obj):
    """Replace inf/NaN (e.g. a DTI with zero income) with None so the result is valid JSON."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: finite(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [finite(v) for v in obj]
    return obj
