"""
Pre-approval underwriting engine.

Imported from the mortgage-agent project (engine/underwriting.py). The calculator page and the
AI assistant both call this module through /api/mortgage/*, so they can never disagree.
All lending rules, limits and the market rate live in rules.json next to this file.

The LLM never does this math. It calls `compute()` as a tool and explains the result.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

RULES_PATH = Path(__file__).with_name("rules.json")
SCENARIOS = ("conservative", "typical", "stretch")


def load_rules(path: str | Path | None = None, overrides: dict | None = None) -> dict:
    rules = json.loads(Path(path or RULES_PATH).read_text(encoding="utf-8"))
    if overrides:  # e.g. output of training/calibrate.py
        for prog, scen in overrides.get("ratios", {}).items():
            for name, vals in scen.items():
                rules["programs"][prog]["ratios"][name].update(vals)
    return rules


def _num(v: Any, d: Any) -> Any:
    try:
        n = float(v)
        return n if math.isfinite(n) else d
    except (TypeError, ValueError):
        return d


def _step_lookup(steps, x):
    for bound, val in steps:
        if x <= bound + 1e-12:
            return val
    return steps[-1][1]


def _step_lookup_lt(steps, x):
    for bound, val in steps:
        if x < bound - 1e-12:
            return val
    return steps[-1][1]


def amortized_payment(principal: float, annual_rate_pct: float, years: int) -> float:
    n = years * 12
    r = annual_rate_pct / 100 / 12
    if principal <= 0:
        return 0.0
    if r == 0:
        return principal / n
    return principal * r / (1 - (1 + r) ** -n)


def normalize(inp: dict, rules: dict) -> dict:
    d = rules["defaults"]
    debts = inp.get("debts") or {}
    term = 15 if _num(inp.get("term_years"), 30) == 15 else 30
    def opt(key):
        v = inp.get(key)
        return None if v is None or v == "" else _num(v, None)
    return {
        "program": inp.get("program") or "conventional",
        "term_years": term,
        "rate": _num(inp.get("rate"), rules["market"]["rate_15yr"] if term == 15 else rules["market"]["rate_30yr"]),
        "credit_score": _num(inp.get("credit_score"), 700),
        "first_time_buyer": inp.get("first_time_buyer") is not False,
        "base_income_annual": max(0, _num(inp.get("base_income_annual"), 0)),
        "variable_income_annual": max(0, _num(inp.get("variable_income_annual"), 0)),
        "self_employed_income_annual": _num(inp.get("self_employed_income_annual"), 0),
        "other_taxable_monthly": max(0, _num(inp.get("other_taxable_monthly"), 0)),
        "nontaxable_monthly": max(0, _num(inp.get("nontaxable_monthly"), 0)),
        "debts": {
            k: max(0, _num(debts.get(k), 0))
            for k in ("auto_monthly", "credit_card_min_monthly", "student_loan_monthly",
                      "student_loan_balance", "other_monthly", "child_support_monthly")
        },
        "down_payment": max(0, _num(inp.get("down_payment"), 0)),
        "property_tax_rate": max(0, _num(inp.get("property_tax_rate"), d["property_tax_rate"])),
        "insurance_rate": max(0, _num(inp.get("insurance_rate"), d["insurance_rate"])),
        "hoa_monthly": max(0, _num(inp.get("hoa_monthly"), 0)),
        "closing_cost_pct": max(0, _num(inp.get("closing_cost_pct"), d["closing_cost_pct"])),
        "county_loan_limit": opt("county_loan_limit"),
        "va_first_use": inp.get("va_first_use") is not False,
        "va_exempt": inp.get("va_exempt") is True,
        "va_region": inp.get("va_region") if inp.get("va_region") in rules["va_residual"]["regions"] else "south",
        "family_size": max(1, round(_num(inp.get("family_size"), 1))),
        "effective_tax_rate": min(0.6, max(0, _num(inp.get("effective_tax_rate"), d["effective_tax_rate"]))),
        "sqft": max(0, _num(inp.get("sqft"), d["sqft"])),
        "target_price": opt("target_price"),
    }


def qualifying_income(x: dict, prog: dict) -> dict:
    base = x["base_income_annual"] / 12
    variable = x["variable_income_annual"] / 12
    self_emp = x["self_employed_income_annual"] / 12
    other = x["other_taxable_monthly"]
    nontax = x["nontaxable_monthly"] * (1 + prog["nontaxable_grossup"])
    total = max(0, base + variable + self_emp + other + nontax)
    return {"base": base, "variable": variable, "self_employed": self_emp,
            "other_taxable": other, "nontaxable_grossed_up": nontax, "total": total}


def monthly_debts(x: dict, program_key: str, prog: dict) -> dict:
    d = x["debts"]
    student = d["student_loan_monthly"]
    rule = "reported payment"
    if student == 0 and d["student_loan_balance"] > 0:
        if prog.get("student_zero_payment_mode") == "va_5pct_annual":
            student = d["student_loan_balance"] * 0.05 / 12
            rule = "VA: 5% of balance / 12 (no payment reported)"
        else:
            student = d["student_loan_balance"] * prog["student_zero_payment_pct"]
            rule = f"{prog['student_zero_payment_pct'] * 100:.1f}% of balance (no payment reported)"
    total = d["auto_monthly"] + d["credit_card_min_monthly"] + student + d["other_monthly"] + d["child_support_monthly"]
    return {"student_loan_used": student, "student_rule": rule, "total": total}


def loan_limit_for(program_key, prog, x, rules) -> float:
    if x["county_loan_limit"] and prog["loan_limit"] != "none":
        return x["county_loan_limit"]
    if prog["loan_limit"] == "conforming":
        return rules["limits"]["conforming_baseline"]
    if prog["loan_limit"] == "fha":
        return rules["limits"]["fha_floor"]
    return math.inf


def min_down_pct(program_key, prog, x) -> float:
    if program_key == "conventional":
        return prog["min_down_pct_first_time"] if x["first_time_buyer"] else prog["min_down_pct"]
    if program_key == "fha":
        return prog["min_down_pct_low_credit"] if x["credit_score"] < prog["min_credit"] else prog["min_down_pct"]
    return prog["min_down_pct"]


def pmi_rate(rules, ltv, credit) -> float:
    if ltv <= 0.80 + 1e-9:
        return 0.0
    bands = rules["pmi"]["credit_bands"]
    idx = next((i for i, b in enumerate(bands) if credit >= b), len(bands) - 1)
    for band in rules["pmi"]["ltv_bands"]:
        if ltv <= band["max_ltv"] + 1e-9:
            return band["rates"][idx]
    return rules["pmi"]["ltv_bands"][-1]["rates"][idx]


def fha_mip_rate(rules, base_loan, ltv, term_years) -> float:
    t = rules["fha_mip"]
    table = t["long_term"] if term_years > 15 else t["short_term"]
    steps = table["le_threshold"] if base_loan <= t["threshold"] else table["gt_threshold"]
    return _step_lookup(steps, ltv)


def housing_at(price, x, program_key, prog, rules) -> dict:
    down = min(x["down_payment"], price)
    base_loan = max(0.0, price - down)
    ltv = base_loan / price if price > 0 else 0.0
    total_loan, upfront, mi_monthly, mi_rate = base_loan, 0.0, 0.0, 0.0

    if prog["mi"] == "fha":
        upfront = base_loan * prog["upfront_fee_pct"]
        total_loan = base_loan + upfront
        mi_rate = fha_mip_rate(rules, base_loan, ltv, x["term_years"])
        mi_monthly = base_loan * mi_rate / 12
    elif prog["mi"] == "usda":
        upfront = base_loan * prog["upfront_fee_pct"]
        total_loan = base_loan + upfront
        mi_rate = prog["annual_fee_pct"]
        mi_monthly = total_loan * mi_rate / 12
    elif program_key == "va":
        down_pct = down / price if price > 0 else 0.0
        table = rules["va_funding_fee"]["first_use" if x["va_first_use"] else "subsequent_use"]
        ff = 0.0 if x["va_exempt"] else _step_lookup_lt(table, down_pct)
        upfront = base_loan * ff
        total_loan = base_loan + upfront
        mi_rate = ff
    elif prog["mi"] == "pmi":
        mi_rate = pmi_rate(rules, ltv, x["credit_score"])
        mi_monthly = base_loan * mi_rate / 12

    pi = amortized_payment(total_loan, x["rate"], x["term_years"])
    tax = price * x["property_tax_rate"] / 12
    ins = price * x["insurance_rate"] / 12
    hoa = x["hoa_monthly"]
    return {
        "price": price, "down_payment": down, "base_loan": base_loan, "total_loan": total_loan, "ltv": ltv,
        "upfront_fee": upfront, "mi_rate": mi_rate,
        "payment": {"principal_interest": pi, "property_tax": tax, "insurance": ins,
                    "mortgage_insurance": mi_monthly, "hoa": hoa, "total": pi + tax + ins + mi_monthly + hoa},
    }


def va_residual_required(rules, x) -> float:
    t = rules["va_residual"]
    col = t["regions"].index(x["va_region"])
    n = x["family_size"]
    if n <= 5:
        return t["table"][str(n)][col]
    return t["table"]["5"][col] + (n - 5) * t["per_additional_member"]


def evaluate(h, x, inc, debts, ratio, program_key, rules) -> dict:
    total_inc = inc["total"]
    front = h["payment"]["total"] / total_inc if total_inc > 0 else math.inf
    back = (h["payment"]["total"] + debts["total"]) / total_inc if total_inc > 0 else math.inf
    res = {"front_dti": front, "back_dti": back, "ok": True, "fails": []}
    if ratio["front"] is not None and front > ratio["front"] + 1e-9:
        res["ok"] = False; res["fails"].append("front_dti")
    if back > ratio["back"] + 1e-9:
        res["ok"] = False; res["fails"].append("back_dti")
    if program_key == "va":
        net = total_inc * (1 - x["effective_tax_rate"])
        maint = x["sqft"] * rules["va_residual"]["maintenance_per_sqft"]
        residual = net - h["payment"]["total"] - debts["total"] - maint
        required = va_residual_required(rules, x) * (1.2 if back > 0.41 else 1.0)
        res["residual_income"], res["residual_required"] = residual, required
        if residual < required - 1e-9:
            res["ok"] = False; res["fails"].append("va_residual")
    return res


def solve_scenario(x, program_key, prog, rules, inc, debts, ratio) -> dict:
    limit = loan_limit_for(program_key, prog, x, rules)
    mdp = min_down_pct(program_key, prog, x)
    upper = 20_000_000.0
    caps = []
    if mdp > 0:
        by_down = x["down_payment"] / mdp
        caps.append(("down_payment", by_down)); upper = min(upper, by_down)
    if math.isfinite(limit):
        by_limit = limit + x["down_payment"]
        caps.append(("loan_limit", by_limit)); upper = min(upper, by_limit)

    def feasible(p):
        return evaluate(housing_at(p, x, program_key, prog, rules), x, inc, debts, ratio, program_key, rules)["ok"]

    lo, hi = 0.0, upper
    if inc["total"] <= 0 or not feasible(min(1000.0, hi)):
        lo = 0.0
    elif feasible(hi):
        lo = hi
    else:
        lo = min(1000.0, hi)
        for _ in range(80):
            if hi - lo <= 0.5:
                break
            mid = (lo + hi) / 2
            if feasible(mid):
                lo = mid
            else:
                hi = mid

    max_price = math.floor((lo + 1e-6) / 1000) * 1000
    h = housing_at(max_price, x, program_key, prog, rules)
    ev = evaluate(h, x, inc, debts, ratio, program_key, rules)

    binding = "income"
    at_cap = next((name for name, v in caps if abs(v - lo) < 1), None)
    if at_cap:
        binding = at_cap
    else:
        probe = evaluate(housing_at(lo + 1000, x, program_key, prog, rules), x, inc, debts, ratio, program_key, rules)
        if probe["fails"]:
            binding = probe["fails"][0]
    if max_price == 0:
        binding = "existing_debts" if debts["total"] >= ratio["back"] * inc["total"] else binding

    return {
        "label": ratio["label"], "front_limit": ratio["front"], "back_limit": ratio["back"],
        "max_price": max_price, "down_payment": h["down_payment"],
        "base_loan": _round(h["base_loan"]), "total_loan": _round(h["total_loan"]), "ltv": h["ltv"],
        "upfront_fee": _round(h["upfront_fee"]), "mi_rate": h["mi_rate"],
        "payment": {k: _round(v * 100) / 100 for k, v in h["payment"].items()},
        "front_dti": ev["front_dti"], "back_dti": ev["back_dti"],
        "residual_income": ev.get("residual_income"), "residual_required": ev.get("residual_required"),
        "binding": binding,
        "cash_to_close_estimate": _round(h["down_payment"] + max_price * x["closing_cost_pct"]),
        "loan_limit_used": limit if math.isfinite(limit) else None,
        "min_down_pct": mdp,
    }


def _round(v: float) -> int:
    """JS Math.round semantics (half rounds up), so Python and JS agree to the cent."""
    return math.floor(v + 0.5)


def compute(inp: dict, rules: dict | None = None) -> dict:
    rules = rules or load_rules()
    x = normalize(inp, rules)
    prog = rules["programs"].get(x["program"])
    if not prog:
        raise ValueError(f"Unknown program: {x['program']}")
    inc = qualifying_income(x, prog)
    debts = monthly_debts(x, x["program"], prog)
    warnings: list[str] = []

    min_credit = prog["min_credit_absolute"] if x["program"] == "fha" else prog["min_credit"]
    credit_ok = x["credit_score"] >= min_credit
    cs = int(x["credit_score"]) if float(x["credit_score"]).is_integer() else x["credit_score"]
    if not credit_ok:
        warnings.append(f"A {cs} credit score is below the {min_credit} minimum most lenders require for {prog['label']}.")
    if x["program"] == "fha" and x["credit_score"] < prog["min_credit"] and credit_ok:
        warnings.append("FHA with a score from 500 to 579 needs at least 10% down.")
    if x["program"] == "va":
        warnings.append("VA has no official minimum score, but most lenders require 580 to 620.")
    if x["program"] == "usda":
        warnings.append("USDA also requires the home to be in an eligible rural area and household income under the county limit.")
    if x["self_employed_income_annual"] != 0:
        warnings.append("Self-employed income is the 2-year average of net business income from your tax returns.")
    if x["variable_income_annual"] > 0:
        warnings.append("Bonus, overtime and commission count only with a 2-year history; enter the 2-year average.")

    scenarios = {s: solve_scenario(x, x["program"], prog, rules, inc, debts, prog["ratios"][s]) for s in SCENARIOS}
    if not credit_ok:
        for s in SCENARIOS:
            scenarios[s]["max_price"] = 0
            scenarios[s]["binding"] = "credit_score"

    if x["program"] == "conventional" and scenarios["stretch"]["binding"] == "loan_limit":
        lim = loan_limit_for("conventional", prog, x, rules)
        warnings.append(f"Your income supports a loan above the ${lim:,.0f} conforming limit; compare a jumbo loan.")
    if x["program"] == "jumbo" and 0 < scenarios["typical"]["base_loan"] <= rules["limits"]["conforming_baseline"]:
        warnings.append("This loan fits under the conforming limit, so a conventional loan will usually price better than jumbo.")

    target = None
    if x["target_price"] and x["target_price"] > 0:
        h = housing_at(x["target_price"], x, x["program"], prog, rules)
        results = {}
        for s in SCENARIOS:
            ev = evaluate(h, x, inc, debts, prog["ratios"][s], x["program"], rules)
            mdp = min_down_pct(x["program"], prog, x)
            lim = loan_limit_for(x["program"], prog, x, rules)
            down_ok = x["down_payment"] >= x["target_price"] * mdp - 0.5
            lim_ok = h["base_loan"] <= lim + 0.5
            results[s] = {"qualifies": ev["ok"] and down_ok and lim_ok and credit_ok,
                          "fails": ev["fails"] + ([] if down_ok else ["down_payment"]) + ([] if lim_ok else ["loan_limit"])}
        t = inc["total"]
        target = {
            "price": x["target_price"], "payment": h["payment"], "total_loan": _round(h["total_loan"]),
            "front_dti": h["payment"]["total"] / t if t > 0 else None,
            "back_dti": (h["payment"]["total"] + debts["total"]) / t if t > 0 else None,
            "scenarios": results,
        }

    return {
        "as_of": rules["as_of"], "program": x["program"], "program_label": prog["label"],
        "inputs": x, "income": inc, "debts": debts, "credit_eligible": credit_ok,
        "scenarios": scenarios, "target": target, "warnings": warnings,
    }


def implied_dti(inp: dict, approved_price: float, rules: dict | None = None) -> dict:
    """Given the amount a lender actually approved, back out the DTI they used."""
    rules = rules or load_rules()
    x = normalize(inp, rules)
    prog = rules["programs"][x["program"]]
    inc = qualifying_income(x, prog)
    debts = monthly_debts(x, x["program"], prog)
    h = housing_at(approved_price, x, x["program"], prog, rules)
    t = inc["total"]
    return {"front_dti": h["payment"]["total"] / t if t > 0 else None,
            "back_dti": (h["payment"]["total"] + debts["total"]) / t if t > 0 else None,
            "payment": h["payment"]}
