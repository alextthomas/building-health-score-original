"""Compare Loan Estimates from different lenders.

Every lender must give the same federal Loan Estimate form (TRID), so offers can be compared field
by field. All numbers here are deterministic: the assistant calls compare() as a tool and never
does this math itself.

Cost over N years = upfront loan costs + interest paid + mortgage insurance paid in the first N years.
Principal paid is left out because it is your own equity, not a cost; this is the fair way to compare
offers with different rates (it follows the "In 5 Years" idea on page 3 of the Loan Estimate).
"""
from __future__ import annotations

import math
from datetime import date

from app.mortgage.underwriting import amortized_payment

LOCK_WARN_DAYS = 7


def _balance_after(loan: float, rate_pct: float, years: int, months: int, pi: float) -> float:
    r = rate_pct / 100 / 12
    months = min(months, years * 12)
    if r == 0:
        return max(0.0, loan - pi * months)
    return max(0.0, loan * (1 + r) ** months - pi * ((1 + r) ** months - 1) / r)


def _cost_over(o: dict, years: float) -> dict:
    months = round(years * 12)
    paid_months = min(months, o["term_years"] * 12)
    bal = _balance_after(o["loan_amount"], o["rate"], o["term_years"], paid_months, o["monthly_pi"])
    principal = o["loan_amount"] - bal
    interest = o["monthly_pi"] * paid_months - principal
    mi = o.get("monthly_mi") or 0.0
    mi_paid = mi * paid_months
    return {"years": years, "interest": interest, "mortgage_insurance": mi_paid, "upfront": o["upfront_cost"],
            "total_cost": o["upfront_cost"] + interest + mi_paid, "principal_paid": principal,
            "balance_left": bal}


def _norm(o: dict) -> dict:
    loan = float(o["loan_amount"])
    rate = float(o["rate"])
    term = int(o.get("term_years") or 30)
    computed = amortized_payment(loan, rate, term)
    pi = float(o["monthly_pi"]) if o.get("monthly_pi") else computed
    upfront = float(o.get("origination_charges") or 0) + float(o.get("services_cost") or 0) - float(o.get("lender_credits") or 0)
    return {**o, "loan_amount": loan, "rate": rate, "term_years": term, "monthly_pi": pi,
            "monthly_pi_computed": computed, "upfront_cost": upfront,
            "monthly_mi": float(o.get("monthly_mi") or 0)}


def compare(offers: list[dict], horizon_years: float = 7, today: date | None = None) -> dict:
    """offers: [{name, loan_amount, rate (%), apr (%), term_years, program, origination_charges (section A,
    includes points), points (dollars, part of A), lender_credits, services_cost (sections B + C),
    monthly_pi, monthly_mi, cash_to_close, rate_lock_expires (YYYY-MM-DD), nmls_id}]"""
    if len(offers) < 1:
        raise ValueError("add at least one offer")
    today = today or date.today()
    horizon_years = max(1.0, min(float(horizon_years), 30.0))
    rows = [_norm(o) for o in offers]
    for r in rows:
        r["cost_5yr"] = _cost_over(r, 5)
        r["cost_horizon"] = _cost_over(r, horizon_years)
        r["flags"] = []
        if abs(r["monthly_pi"] - r["monthly_pi_computed"]) > 5:
            r["flags"].append(f"The monthly principal and interest entered differs from what this rate and loan amount "
                              f"give (${r['monthly_pi_computed']:,.0f}). Check the numbers against page 1.")
        if r.get("apr") and r["apr"] - r["rate"] > 0.5:
            r["flags"].append("The APR is well above the rate, which means sizable fees or points. Check page 2, section A.")
        if r.get("apr") and r["apr"] + 0.001 < r["rate"]:
            r["flags"].append("The APR is lower than the rate, which is unusual. Check that the two weren't swapped.")
        exp = r.get("rate_lock_expires")
        if exp:
            try:
                days = (date.fromisoformat(str(exp)[:10]) - today).days
                r["lock_days_left"] = days
                if days < 0:
                    r["flags"].append("The rate lock has expired; ask the lender for an updated Loan Estimate.")
                elif days <= LOCK_WARN_DAYS:
                    r["flags"].append(f"The rate lock expires in {days} day{'s' if days != 1 else ''}.")
            except ValueError:
                r["flags"].append("The rate lock date couldn't be read; use YYYY-MM-DD.")

    # warnings that apply to the comparison as a whole
    warnings = []
    loans = [r["loan_amount"] for r in rows]
    if len(rows) > 1 and (max(loans) - min(loans)) > 0.02 * min(loans):
        warnings.append("The loan amounts differ by more than 2%, so totals aren't directly comparable. "
                        "Ask each lender to quote the same loan amount.")
    if len({r["term_years"] for r in rows}) > 1:
        warnings.append("The offers have different loan terms. A shorter term costs more each month but much less interest.")
    if len({(r.get("program") or "").lower() for r in rows if r.get("program")}) > 1:
        warnings.append("The offers are for different loan types (for example FHA and conventional), which have different "
                        "mortgage insurance rules.")
    dates = {r.get("estimate_date") for r in rows if r.get("estimate_date")}
    if len(dates) > 1:
        warnings.append("These Loan Estimates were issued on different days. Rates move daily, so ask for estimates on the same day.")

    best = {}
    if len(rows) > 1:
        best["lowest_rate"] = min(range(len(rows)), key=lambda i: rows[i]["rate"])
        with_apr = [i for i, r in enumerate(rows) if r.get("apr")]
        if with_apr:
            best["lowest_apr"] = min(with_apr, key=lambda i: rows[i]["apr"])
        best["lowest_upfront"] = min(range(len(rows)), key=lambda i: rows[i]["upfront_cost"])
        best["lowest_monthly"] = min(range(len(rows)), key=lambda i: rows[i]["monthly_pi"] + rows[i]["monthly_mi"])
        best["lowest_cost_5yr"] = min(range(len(rows)), key=lambda i: rows[i]["cost_5yr"]["total_cost"])
        best["lowest_cost_horizon"] = min(range(len(rows)), key=lambda i: rows[i]["cost_horizon"]["total_cost"])

        # break-even: paying more upfront for a lower payment, measured against the cheapest-upfront offer
        base = rows[best["lowest_upfront"]]
        base_m = base["monthly_pi"] + base["monthly_mi"]
        for r in rows:
            m = r["monthly_pi"] + r["monthly_mi"]
            extra, saves = r["upfront_cost"] - base["upfront_cost"], base_m - m
            if r is base or extra <= 0:
                r["breakeven"] = None
            elif saves <= 0:
                r["breakeven"] = {"vs": base.get("name"), "months": None, "extra_upfront": extra,
                                  "monthly_savings": saves, "never": True}
            else:
                r["breakeven"] = {"vs": base.get("name"), "months": math.ceil(extra / saves), "extra_upfront": extra,
                                  "monthly_savings": saves, "never": False}
    return {"horizon_years": horizon_years, "offers": rows, "best": best, "warnings": warnings,
            "method": "Cost = upfront loan costs (section A + services in B and C, minus lender credits) plus interest "
                      "and mortgage insurance paid over the period. Principal repaid is equity, not a cost."}
