"""Document intelligence: PDF -> pages -> LLM extraction with citations -> verification.

Every extracted fact carries {doc, page, quote}. `verify_quote` checks that the quote
really appears on the cited page; facts that fail are marked unverified and are NOT
used for scoring. This is the anti-hallucination guarantee shown in the demo.
"""
from __future__ import annotations

import re
from difflib import SequenceMatcher
from pathlib import Path

import pymupdf

from app import llm

# Field -> (type, description for the model)
SCHEMA: dict[str, tuple[str, str]] = {
    "year_built": ("number", "Year the building was constructed"),
    "stories": ("number", "Number of stories"),
    "units": ("number", "Number of residential units"),
    "annual_assessment_income": ("number", "Total annual owner assessment income in dollars"),
    "annual_reserve_contribution": ("number", "Annual contribution/transfer to the reserve fund in dollars (from the budget)"),
    "recommended_reserve_contribution": ("number", "Annual reserve contribution recommended by the reserve study, in dollars"),
    "reserve_balance": ("number", "Current reserve fund balance in dollars"),
    "fully_funded_balance": ("number", "Fully funded reserve balance in dollars"),
    "percent_funded": ("number", "Reserve percent funded, as a number 0-150"),
    "reserve_study_date": ("string", "Date of the reserve study report, e.g. 'March 10, 2025'"),
    "reserve_study_independent": ("boolean", "True if the reserve study was prepared by an independent professional/firm"),
    "insurance_premium_current": ("number", "Current annual master policy premium in dollars"),
    "insurance_premium_prior": ("number", "Prior/expiring annual master policy premium in dollars"),
    "insurance_nonrenewal_or_surplus": ("boolean", "True if a carrier non-renewed/threatened non-renewal, or coverage moved to surplus lines"),
    "insurance_deductible": ("string", "Deductible terms (e.g. named storm % deductible)"),
    "structural_concern": ("boolean", "True if any report documents structural deterioration OR building-envelope defects needing major repair "
                                      "(e.g. concrete spalling, corroded rebar, water intrusion, defective flashing, concealed moisture/framing damage)"),
    "major_repair_cost": ("number", "Estimated cost in dollars of the major repair/remediation identified"),
    "litigation": ("boolean", "True if the association is party to active litigation"),
    "special_assessment_discussed": ("boolean", "True only if a special assessment is approved, proposed or being considered. "
                                                "A regular/annual assessment increase is NOT a special assessment. "
                                                "Statements that none are anticipated mean false"),
    "special_assessment_per_unit": ("number", "Special assessment amount per unit in dollars, if stated"),
    "prior_special_assessment_5y": ("boolean", "True if a special assessment was levied in the last 5 years"),
    "deferred_maintenance": ("list", "List of maintenance/replacement projects explicitly deferred or postponed"),
}

SYSTEM = """You are a meticulous condominium/HOA due-diligence analyst working for a mortgage lender.
You extract facts ONLY from the provided document text. Never guess or use outside knowledge.
For every fact you report you MUST give the page number and an EXACT quote copied verbatim from that page
(one sentence or phrase, max 40 words) that proves it. If a field is not stated in this document, OMIT it -
do not output null or false for things the document does not mention. Copy quotes character-for-character;
do not add colons or reformat table cells.
Red flags must be genuine negatives for a lender or insurer. Never list positive or neutral facts
(e.g. strong funding, no special assessments, routine increases) as red flags.
Return strictly valid JSON."""


def read_pdf(path: Path) -> list[str]:
    with pymupdf.open(path) as doc:
        return [page.get_text() for page in doc]


def _norm(s: str) -> str:
    s = s.lower().replace("’", "'").replace("–", "-").replace("—", "-")
    s = re.sub(r"[:;|*•]", " ", s)  # table-cell punctuation models add when quoting tables
    return re.sub(r"\s+", " ", s).strip()


# A quote like "no special assessments are anticipated" must never support a True flag.
# Field-specific so conditional language ("may non-renew if ... not complete") is NOT treated as a denial.
NEGATIONS = {
    "special_assessment_discussed": re.compile(r"\bno (special )?assessments?\b|special assessments? (are|is|were|was|have been) not\b|\bnot anticipat", re.I),
    "prior_special_assessment_5y": re.compile(r"\bno special assessments?\b|have not been levied|were not levied", re.I),
    "litigation": re.compile(r"\bno (pending |active |known )?(litigation|lawsuits?)\b|not (a )?party to", re.I),
    "structural_concern": re.compile(r"\bno structural (deficienc|concern|issue|defect)|\bno deficiencies\b", re.I),
}


def verify_quote(quote: str, page_text: str, threshold: float = 0.9) -> bool:
    """True if `quote` appears on the page (whitespace/case-insensitive, tolerant of tiny OCR-style diffs)."""
    q, t = _norm(quote or ""), _norm(page_text or "")
    if len(q) < 8:
        return False
    if q in t:
        return True
    # fuzzy: best matching window of the same length
    best = 0.0
    step = max(1, len(q) // 4)
    for i in range(0, max(1, len(t) - len(q) + 1), step):
        best = max(best, SequenceMatcher(None, q, t[i:i + len(q)]).ratio())
        if best >= threshold:
            return True
    return False


def _prompt(doc_name: str, pages: list[str]) -> str:
    fields = "\n".join(f'- "{k}" ({t}): {d}' for k, (t, d) in SCHEMA.items())
    body = "\n\n".join(f"[Page {i}]\n{p.strip()}" for i, p in enumerate(pages, 1))
    return f"""Document: {doc_name}

{body}

---
Extract any of these fields that this document states:
{fields}

Also list red flags a lender/insurer should know about (special assessments, structural issues, litigation,
insurance problems, underfunded reserves, deferred maintenance).

Return JSON exactly in this shape:
{{
  "document_type": "budget | reserve_study | board_minutes | insurance | engineering_report | other",
  "facts": {{ "<field>": {{"value": <value>, "page": <int>, "quote": "<verbatim quote>"}} }},
  "red_flags": [ {{"title": "<short>", "severity": "high|medium|low", "detail": "<one sentence>", "page": <int>, "quote": "<verbatim quote>"}} ]
}}"""


def _coerce(field: str, value):
    kind = SCHEMA[field][0]
    if value is None:
        return None
    if kind == "number":
        if isinstance(value, (int, float)):
            return float(value)
        m = re.sub(r"[^\d.\-]", "", str(value))
        return float(m) if m not in ("", ".", "-") else None
    if kind == "boolean":
        return value if isinstance(value, bool) else str(value).strip().lower() in ("true", "yes", "1")
    if kind == "list":
        return value if isinstance(value, list) else [str(value)]
    return str(value)


def extract_document(path: Path) -> dict:
    pages = read_pdf(path)
    raw = llm.chat_json(SYSTEM, _prompt(path.name, pages))
    facts, flags = {}, []
    for field, item in (raw.get("facts") or {}).items():
        if field not in SCHEMA or not isinstance(item, dict):
            continue
        page = int(item.get("page") or 0)
        quote = str(item.get("quote") or "")
        ok = 1 <= page <= len(pages) and verify_quote(quote, pages[page - 1])
        if not ok:  # model may cite the wrong page; accept if quote is verbatim on another page
            for i, p in enumerate(pages, 1):
                if verify_quote(quote, p):
                    page, ok = i, True
                    break
        value = _coerce(field, item.get("value"))
        if value is None or value == []:
            continue  # model emitted an empty field - nothing to verify
        if value is True and field in NEGATIONS and NEGATIONS[field].search(quote):
            value = False  # negation guard: the quote says it did NOT happen
        facts[field] = {"value": value, "doc": path.name, "page": page, "quote": quote, "verified": ok}
    for f in raw.get("red_flags") or []:
        if not isinstance(f, dict):
            continue
        page = int(f.get("page") or 0)
        quote = str(f.get("quote") or "")
        if any(rx.search(quote) for rx in NEGATIONS.values()):
            continue  # "red flag" whose own evidence is a denial (e.g. "no special assessments are anticipated")
        ok = 1 <= page <= len(pages) and verify_quote(quote, pages[page - 1])
        if not ok:
            for i, p in enumerate(pages, 1):
                if verify_quote(quote, p):
                    page, ok = i, True
                    break
        flags.append({"title": str(f.get("title", ""))[:120], "severity": str(f.get("severity", "medium")).lower(),
                      "detail": str(f.get("detail", ""))[:400], "doc": path.name, "page": page,
                      "quote": quote, "verified": ok})
    return {"doc": path.name, "document_type": raw.get("document_type", "other"),
            "pages": len(pages), "facts": facts, "red_flags": flags}


# Which document type is most authoritative for each field (first wins when merging).
PRIORITY = {
    "reserve_study": ["recommended_reserve_contribution", "reserve_balance", "fully_funded_balance", "percent_funded",
                      "reserve_study_date", "reserve_study_independent"],
    "budget": ["annual_assessment_income", "annual_reserve_contribution", "prior_special_assessment_5y"],
    "insurance": ["insurance_premium_current", "insurance_premium_prior", "insurance_nonrenewal_or_surplus", "insurance_deductible"],
    "engineering_report": ["structural_concern", "major_repair_cost"],
}


def merge(extractions: list[dict]) -> dict:
    """Merge per-document facts into one fact sheet. Verified facts beat unverified;
    authoritative document types beat others; booleans that are True anywhere (verified) win."""
    merged: dict[str, dict] = {}

    def rank(ex, field):
        pri = 0 if field in PRIORITY.get(ex["document_type"], []) else 1
        return pri

    for field, (kind, _) in SCHEMA.items():
        cands = []
        for ex in extractions:
            f = ex["facts"].get(field)
            if f and f["value"] not in (None, "", []):
                cands.append((not f["verified"], rank(ex, field), f))
        if not cands:
            continue
        if kind == "boolean":
            trues = [c for c in cands if c[2]["value"] is True]
            cands = trues or cands
        if kind == "list":
            items, first = [], None
            for c in sorted(cands, key=lambda c: (c[0], c[1])):
                if c[2]["verified"]:
                    first = first or c[2]
                    items += [i for i in c[2]["value"] if i not in items]
            if first:
                merged[field] = {**first, "value": items}
            continue
        merged[field] = sorted(cands, key=lambda c: (c[0], c[1]))[0][2]
    return merged
