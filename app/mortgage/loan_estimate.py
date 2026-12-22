"""Read the numbers off a Loan Estimate PDF with the AI model, for the offer comparison.

The PDF is read in memory and never saved. Each value the model returns is checked against the
document text; values that can't be found there are dropped, and the user confirms the rest in the form.
"""
from __future__ import annotations

import re

import pymupdf

from app import llm

FIELDS = {
    "name": "lender name (the company, top of page 1)",
    "nmls_id": "the loan officer's NMLS ID number, or the lender's if only that is shown (page 3)",
    "loan_officer": "the loan officer's name (page 3, Contact Information)",
    "contact_email": "the loan officer's email address (page 3, Contact Information), or the lender's if only that is shown",
    "program": "loan type: conventional, fha, va or usda (page 1, 'Loan Type')",
    "loan_amount": "loan amount in dollars (page 1)",
    "rate": "interest rate in percent, e.g. 6.875 (page 1)",
    "apr": "Annual Percentage Rate (APR) in percent (page 3, Comparisons)",
    "term_years": "loan term in years (page 1)",
    "monthly_pi": "monthly principal & interest in dollars (page 1)",
    "monthly_mi": "monthly mortgage insurance in dollars for the first years, 0 if none (page 1)",
    "origination_charges": "section A Origination Charges total in dollars (page 2)",
    "points": "dollar amount of the '% of Loan Amount (Points)' line in section A, 0 if none (page 2)",
    "services_b": "section B total, Services You Cannot Shop For, in dollars (page 2)",
    "services_c": "section C total, Services You Can Shop For, in dollars (page 2)",
    "lender_credits": "Lender Credits as a positive dollar amount, 0 if none (page 2, section J)",
    "cash_to_close": "Estimated Cash to Close in dollars (page 1)",
    "rate_lock_expires": "rate lock expiration date as YYYY-MM-DD, or null if the rate is not locked (page 1)",
    "estimate_date": "the date the estimate was issued (Date Issued) as YYYY-MM-DD (page 1)",
}
NUMERIC = {"loan_amount", "rate", "apr", "term_years", "monthly_pi", "monthly_mi", "origination_charges",
           "points", "services_b", "services_c", "lender_credits", "cash_to_close"}

SYSTEM = ("You read US mortgage Loan Estimate forms (the standard 3-page TRID form) and copy numbers off them. "
          "Copy values exactly as printed; never estimate or calculate a value that isn't printed, use null instead. "
          "Return strictly valid JSON.")


class NotALoanEstimate(ValueError):
    pass


def _num(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = re.sub(r"[,$%\s]", "", str(v)).replace("(", "-").replace(")", "")
    try:
        return float(s)
    except ValueError:
        return None


def _in_text(v: float, text: str) -> bool:
    """Is this number printed in the document (allowing for formatting like 1,234 or 6.875%)?"""
    if v == 0:
        return True  # "0" / blank lines are common and harmless
    digits = re.sub(r"[^\d.]", " ", text.replace(",", ""))
    nums = set()
    for tok in digits.split():
        try:
            nums.add(round(float(tok.strip(".")), 3))
        except ValueError:
            pass
    return round(abs(v), 3) in nums


def extract(pdf: bytes) -> dict:
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        pages = [p.get_text() for p in doc][:4]
    text = "\n".join(pages)
    if not text.strip():
        raise NotALoanEstimate("This PDF has no readable text (it may be a scan). Enter the numbers by hand.")
    if "loan estimate" not in text.lower():
        raise NotALoanEstimate("This doesn't look like a Loan Estimate. Upload the 3-page form your lender sent.")
    prompt = ("Fill in this JSON object from the Loan Estimate below. Keys and what they mean:\n"
              + "\n".join(f'- "{k}": {d}' for k, d in FIELDS.items())
              + "\nNumbers as plain numbers without $ or commas.\n\nLoan Estimate text:\n" + text[:20000])
    raw = llm.chat_json(SYSTEM, prompt)

    out, dropped = {}, []
    for k in FIELDS:
        v = raw.get(k)
        if v in (None, ""):
            continue
        if k in NUMERIC:
            n = _num(v)
            if n is None:
                continue
            if not _in_text(n, text):
                dropped.append(k)  # model produced a number that isn't on the form
                continue
            out[k] = int(n) if k == "term_years" else n
        elif k in ("rate_lock_expires", "estimate_date"):
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(v)):
                out[k] = str(v)
        elif k == "program":
            p = str(v).strip().lower()
            if p in ("conventional", "fha", "va", "usda"):
                out[k] = p
        elif k == "contact_email":
            e = str(v).strip().lower()
            if re.fullmatch(r"[^@\s<>,;\"'()\\]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}", e) and e in text.lower():
                out[k] = e
            else:
                dropped.append(k)
        elif k == "loan_officer":
            nm = re.sub(r"\s+", " ", str(v)).strip()[:120]
            if nm and nm.lower() in re.sub(r"\s+", " ", text).lower():
                out[k] = nm
            else:
                dropped.append(k)
        elif k == "nmls_id":
            d = re.sub(r"\D", "", str(v))
            if d and d in re.sub(r"\D", " ", text).split():
                out[k] = d
        else:
            out[k] = str(v).strip()[:120]
    # the form prints B and C separately; the comparison uses their sum
    b, c = out.pop("services_b", None), out.pop("services_c", None)
    if b is not None or c is not None:
        out["services_cost"] = (b or 0) + (c or 0)
    dropped = sorted({"services_cost" if d in ("services_b", "services_c") else d for d in dropped})
    return {"fields": out, "not_verified": dropped,
            "note": "Read by AI from your PDF. Check every value against the form before comparing."}
