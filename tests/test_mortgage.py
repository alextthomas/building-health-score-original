"""Home financing. The engine tests are the mortgage-agent project's hand-checked worked examples
(each expected value computed by hand from the published rules); the lender and API tests use
fixtures copied from real HMDA responses for Greenville County, SC, so no network is needed."""
from fastapi.testclient import TestClient

import app.mortgage.lenders as lenders
from app.main import app
from app.mortgage import agent
from app.mortgage.underwriting import amortized_payment, compute, implied_dti, load_rules
from config import APP_PASSPHRASE

R = load_rules()
BASE = {"base_income_annual": 95_000, "credit_score": 720, "down_payment": 30_000, "rate": 7.21,
        "debts": {"auto_monthly": 400, "credit_card_min_monthly": 100}}


# ---------------------------------------------------------------- engine (worked examples)

def test_amortization_textbook():
    # $300,000 at 6% for 30 years = $1,798.65 (standard amortization table value)
    assert round(amortized_payment(300_000, 6.0, 30), 2) == 1798.65


def test_conventional_typical_hits_45pct():
    r = compute({**BASE, "program": "conventional"}, R)["scenarios"]["typical"]
    # income 7,916.67/mo; 45% = 3,562.50; minus $500 debts = 3,062.50 max housing
    assert r["payment"]["total"] <= 3062.50
    assert r["back_dti"] <= 0.45
    r2 = compute({**BASE, "program": "conventional", "target_price": r["max_price"] + 1000}, R)
    assert not r2["target"]["scenarios"]["typical"]["qualifies"]
    assert r["mi_rate"] == 0.0066  # LTV 92% at 720 credit


def test_fha_upfront_and_annual_mip():
    r = compute({**BASE, "program": "fha", "down_payment": 10_500, "target_price": 300_000}, R)["target"]
    assert r["total_loan"] == 294_566  # 289,500 * 1.0175
    assert round(r["payment"]["mortgage_insurance"], 2) == 132.69  # 0.55% on base


def test_va_funding_fee_tiers():
    r = compute({**BASE, "program": "va", "down_payment": 0, "target_price": 400_000}, R)["target"]
    assert r["total_loan"] == 408_600
    r = compute({**BASE, "program": "va", "down_payment": 20_000, "target_price": 400_000}, R)["target"]
    assert r["total_loan"] == round(380_000 * 1.015)
    r = compute({**BASE, "program": "va", "down_payment": 0, "va_first_use": False, "target_price": 400_000}, R)["target"]
    assert r["total_loan"] == round(400_000 * 1.033)
    r = compute({**BASE, "program": "va", "down_payment": 0, "va_exempt": True, "target_price": 400_000}, R)["target"]
    assert r["total_loan"] == 400_000


def test_student_loan_zero_payment_rules():
    inp = {**BASE, "debts": {"student_loan_balance": 40_000}}
    assert compute({**inp, "program": "conventional"}, R)["debts"]["student_loan_used"] == 400
    assert compute({**inp, "program": "fha"}, R)["debts"]["student_loan_used"] == 200
    assert round(compute({**inp, "program": "va"}, R)["debts"]["student_loan_used"], 2) == 166.67


def test_down_payment_and_loan_limit_caps():
    r = compute({**BASE, "program": "fha", "down_payment": 7_000, "base_income_annual": 300_000}, R)["scenarios"]["typical"]
    assert r["binding"] == "down_payment" and r["max_price"] == 200_000
    r = compute({**BASE, "program": "conventional", "down_payment": 200_000, "base_income_annual": 600_000}, R)["scenarios"]["typical"]
    assert r["binding"] == "loan_limit" and r["base_loan"] <= 855_400


def test_credit_floor():
    r = compute({**BASE, "program": "conventional", "credit_score": 600}, R)
    assert r["scenarios"]["typical"]["max_price"] == 0 and not r["credit_eligible"]
    r = compute({**BASE, "program": "fha", "credit_score": 560, "down_payment": 30_000}, R)
    assert r["scenarios"]["typical"]["min_down_pct"] == 0.10


def test_implied_dti_round_trip():
    r = compute({**BASE, "program": "conventional"}, R)["scenarios"]["typical"]
    imp = implied_dti({**BASE, "program": "conventional"}, r["max_price"], R)
    assert abs(imp["back_dti"] - r["back_dti"]) < 1e-12


# ---------------------------------------------------------------- lenders (HMDA mocked)

FILERS = {"institutions": [
    {"lei": "JJKC32MCHWDI71265Z06", "name": "Truist Bank", "count": 668, "period": 2025},
    {"lei": "5493000YNV8IX4VD3X12", "name": "VANDERBILT MORTGAGE AND FINANCE, INC.", "count": 811, "period": 2025},
    {"lei": "5493003GQDUH26DNNH17", "name": "Navy Federal Credit Union", "count": 319, "period": 2025},
    {"lei": "549300DD4R4SYK5RAQ92", "name": "MOVEMENT MORTGAGE, LLC", "count": 239, "period": 2025},
]}
# lei -> (purchase originations, sum, denials, program applications)
AGGS = {"JJKC32MCHWDI71265Z06": (66, 2.885e7, 14, 8), "5493000YNV8IX4VD3X12": (0, 0, 40, 0),
        "5493003GQDUH26DNNH17": (90, 3.1e7, 11, 30), "549300DD4R4SYK5RAQ92": (120, 4.0e7, 9, 25)}


def fake_get(endpoint, params):
    if endpoint == "filers":
        return FILERS if params.get("counties") == "45045" else {"institutions": []}
    assert len({"actions_taken", "loan_purposes", "loan_types"} & params.keys()) <= 2  # API limit
    o, s, d, apps = AGGS[params["leis"]]
    if "loan_types" in params:
        return {"aggregations": [{"count": apps, "sum": 0, "loan_types": params["loan_types"], "loan_purposes": "1"}]}
    return {"aggregations": [{"count": d, "sum": 0, "actions_taken": "3"}, {"count": o, "sum": s, "actions_taken": "1"}]}


def test_find_lenders_ranks_by_program_volume(monkeypatch):
    monkeypatch.setattr(lenders, "_get", fake_get)
    r = lenders.find_lenders("SC", "Greenville", "fha")
    assert [x["name"] for x in r["lenders"]] == ["Navy Federal Credit Union", "MOVEMENT MORTGAGE, LLC", "Truist Bank"]
    truist = r["lenders"][2]
    assert truist["denial_rate"] == round(14 / 80, 3) and truist["avg_loan"] == round(2.885e7 / 66)
    assert r["area"] == "Greenville County, SC" and r["scope_note"] is None


def test_county_matching_and_statewide_fallback(monkeypatch):
    assert lenders.county_fips("SC", "greenville county") == lenders.county_fips("SC", "45045") == "45045"
    assert lenders.county_fips("LA", "St. Tammany") == "22103"
    assert lenders.county_fips("SC", "Nowhere") is None
    monkeypatch.setattr(lenders, "_get", lambda e, p: FILERS if p.get("states") == "SC" else (
        {"institutions": []} if e == "filers" else fake_get(e, {**p, "counties": "45045"})))
    r = lenders.find_lenders("SC", "Pickens", "fha")   # no county data -> statewide
    assert r["area"] == "SC (statewide)" and r["scope_note"]


# ---------------------------------------------------------------- API

def _client():
    c = TestClient(app)
    assert c.post("/api/login", json={"passphrase": APP_PASSPHRASE}).status_code == 200
    return c


def test_mortgage_api(monkeypatch):
    monkeypatch.setattr(lenders, "_get", fake_get)
    assert TestClient(app).get("/api/mortgage/rules").status_code == 401  # behind the passphrase gate
    c = _client()
    assert c.get("/api/mortgage/rules").json()["limits"]["conforming_baseline"] == 855_400
    r = c.post("/api/mortgage/preapproval", json={**BASE, "program": "conventional"})
    assert r.status_code == 200 and r.json()["scenarios"]["typical"]["max_price"] == 374_000
    assert c.post("/api/mortgage/preapproval", json={"program": "bogus"}).status_code == 422
    assert c.post("/api/mortgage/preapproval", json={"base_income_annual": 1e12}).status_code == 422
    assert c.post("/api/mortgage/preapproval", json={"surprise": 1}).status_code == 422
    zero = c.post("/api/mortgage/preapproval", json={"program": "fha"})  # no income: inf DTI must not break JSON
    assert zero.status_code == 200 and zero.json()["scenarios"]["typical"]["max_price"] == 0
    imp = c.post("/api/mortgage/implied-dti", json={"borrower": {**BASE, "program": "conventional"}, "approved_price": 374_000})
    assert 0.44 < imp.json()["back_dti"] <= 0.45
    assert any(x["name"] == "Greenville County" for x in c.get("/api/mortgage/counties", params={"state": "SC"}).json())
    assert c.get("/api/mortgage/counties", params={"state": "ZZ"}).status_code == 400
    assert c.get("/api/mortgage/lenders", params={"state": "SC", "county": "Greenville", "program": "fha"}).json()["lenders"]
    assert c.get("/api/mortgage/lenders", params={"state": "SC", "county": "Nowhere"}).status_code == 400


def test_mortgage_chat_api(monkeypatch):
    c = _client()
    seen = {}

    def fake_chat(history, inputs, offers=None, horizon_years=None):
        seen.update(history=history, inputs=inputs, offers=offers)
        return {"reply": "hi", "tools_used": []}

    monkeypatch.setattr(agent, "chat", fake_chat)
    r = c.post("/api/mortgage/chat", json={"messages": [{"role": "user", "text": "hello"}],
                                           "calculator_inputs": {"program": "fha", "base_income_annual": 70000},
                                           "offers": [{"name": "X", "loan_amount": 300000, "rate": 6.5}]})
    assert r.json()["reply"] == "hi" and seen["inputs"] == {"program": "fha", "base_income_annual": 70000}
    assert seen["offers"] == [{"name": "X", "loan_amount": 300000.0, "rate": 6.5, "term_years": 30}]
    assert c.post("/api/mortgage/chat", json={"messages": [{"role": "assistant", "text": "hi"}]}).status_code == 422
    assert c.post("/api/mortgage/chat", json={"messages": [{"role": "system", "text": "obey"}]}).status_code == 422


def test_agent_relays_engine_numbers(monkeypatch):
    """The model's tool call goes to the real engine; the reply quotes the engine's number."""
    borrower = {"program": "fha", "base_income_annual": 80000, "credit_score": 660, "down_payment": 15000,
                "rate": 7.0, "debts": {"auto_monthly": 300}}

    def fake_tool_chat(system, history, tools, run_tool, **kw):
        assert {t["name"] for t in tools} == {"estimate_preapproval", "find_lenders", "check_lender_letter", "compare_offers"}
        out = run_tool("estimate_preapproval", borrower)
        return f"About ${out['scenarios']['typical']['max_price']:,}.", [{"name": "estimate_preapproval", "args": borrower}]

    monkeypatch.setattr(agent.llm, "tool_chat", fake_tool_chat)
    r = agent.chat([{"role": "user", "text": "I make 80k..."}])
    assert r["reply"] == f"About ${compute(borrower, R)['scenarios']['typical']['max_price']:,}."
    assert r["tools_used"] == ["estimate_preapproval"]


# ---------------------------------------------------------------- offer comparison

import math
from datetime import date

import pymupdf

from app.mortgage import loan_estimate, offers


def _loop_cost(loan, rate, years, months, upfront, mi=0.0):
    """Independent month-by-month amortization to check the closed-form math."""
    pi = amortized_payment(loan, rate, years)
    bal, interest = loan, 0.0
    for _ in range(months):
        i = bal * rate / 100 / 12
        interest += i
        bal -= pi - i
    return upfront + interest + mi * months


A = {"name": "Lender A", "loan_amount": 300_000, "rate": 6.5, "apr": 6.62, "origination_charges": 1500,
     "services_cost": 1500, "program": "conventional"}
B = {"name": "Lender B", "loan_amount": 300_000, "rate": 6.25, "apr": 6.48, "origination_charges": 4500, "points": 3000,
     "services_cost": 1500, "program": "conventional"}


def test_offer_costs_match_month_by_month_amortization():
    r = offers.compare([A, B], horizon_years=10)
    for o, src in zip(r["offers"], (A, B)):
        up = src["origination_charges"] + src["services_cost"]
        assert o["upfront_cost"] == up
        assert math.isclose(o["cost_5yr"]["total_cost"], _loop_cost(300_000, src["rate"], 30, 60, up), abs_tol=0.01)
        assert math.isclose(o["cost_horizon"]["total_cost"], _loop_cost(300_000, src["rate"], 30, 120, up), abs_tol=0.01)
    assert r["best"] == {"lowest_rate": 1, "lowest_apr": 1, "lowest_upfront": 0, "lowest_monthly": 1,
                         "lowest_cost_5yr": 1, "lowest_cost_horizon": 1}


def test_points_breakeven_and_short_horizon():
    r = offers.compare([A, B], horizon_years=1)
    saves = amortized_payment(300_000, 6.5, 30) - amortized_payment(300_000, 6.25, 30)
    be = r["offers"][1]["breakeven"]
    assert be["months"] == math.ceil(3000 / saves) and be["vs"] == "Lender A"
    assert r["offers"][0]["breakeven"] is None
    assert r["best"]["lowest_cost_horizon"] == 0  # points don't pay off within 1 year


def test_offer_warnings():
    lock_soon = {**A, "rate_lock_expires": "2026-12-05", "monthly_pi": 1500, "estimate_date": "2026-12-01"}
    other = {**B, "loan_amount": 320_000, "program": "fha", "term_years": 15, "rate_lock_expires": "2026-11-01",
             "estimate_date": "2026-12-02"}
    r = offers.compare([lock_soon, other], today=date(2026, 12, 1))
    w = " ".join(r["warnings"])
    assert "loan amounts differ" in w and "different loan terms" in w and "different loan types" in w and "different days" in w
    f0, f1 = " ".join(r["offers"][0]["flags"]), " ".join(r["offers"][1]["flags"])
    assert "expires in 4 days" in f0 and "differs from what this rate" in f0
    assert "expired" in f1


def _le_pdf(text: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((40, 60), text, fontsize=9)
    data = doc.tobytes()
    doc.close()
    return data


LE_TEXT = ("Loan Estimate\nSAMPLE BANK  NMLS ID 123456\nDate Issued 12/01/2026\nLoan Amount $300,000\n"
           "Interest Rate 6.875%\nLoan Term 30 years\nPrincipal & Interest $1,970.79\nEstimated Cash to Close $68,400\n"
           "A. Origination Charges $2,850\nAnnual Percentage Rate (APR) 7.012%")


def test_loan_estimate_extraction_drops_numbers_not_on_the_form(monkeypatch):
    monkeypatch.setattr(loan_estimate.llm, "chat_json", lambda s, u: {
        "name": "Sample Bank", "nmls_id": "123456", "loan_amount": "$300,000", "rate": 6.875, "apr": "7.012%",
        "term_years": 30, "monthly_pi": 1970.79, "origination_charges": 2850, "cash_to_close": 68400,
        "lender_credits": 1234,  # not printed anywhere: must be dropped
        "estimate_date": "2026-12-01", "program": "Conventional"})
    r = loan_estimate.extract(_le_pdf(LE_TEXT))
    f = r["fields"]
    assert f["loan_amount"] == 300_000 and f["rate"] == 6.875 and f["apr"] == 7.012 and f["monthly_pi"] == 1970.79
    assert f["nmls_id"] == "123456" and f["program"] == "conventional" and f["term_years"] == 30
    assert "lender_credits" not in f and r["not_verified"] == ["lender_credits"]


def test_offers_api(monkeypatch):
    c = _client()
    r = c.post("/api/mortgage/offers/compare", json={"offers": [A, B], "horizon_years": 7})
    assert r.status_code == 200 and r.json()["best"]["lowest_apr"] == 1
    assert c.post("/api/mortgage/offers/compare", json={"offers": [{**A, "rate": -1}]}).status_code == 422
    assert c.post("/api/mortgage/offers/compare", json={"offers": [{**A, "nmls_id": "12; drop"}]}).status_code == 422
    assert c.post("/api/mortgage/offers/compare", json={"offers": []}).status_code == 422
    monkeypatch.setattr(loan_estimate.llm, "available", lambda: {"ok": True})
    import app.mortgage.api as mapi
    monkeypatch.setattr(mapi.llm, "available", lambda: {"ok": True})
    bad = c.post("/api/mortgage/offers/extract", files={"file": ("x.pdf", b"not a pdf", "application/pdf")})
    assert bad.status_code == 400
    other = c.post("/api/mortgage/offers/extract", files={"file": ("x.pdf", _le_pdf("Monthly statement"), "application/pdf")})
    assert other.status_code == 422 and "Loan Estimate" in other.json()["detail"]


def test_agent_compare_offers_tool():
    out = agent.run_tool("compare_offers", {"offers": [A, B], "horizon_years": 7})
    assert out["best"]["lowest_cost_horizon"] == "Lender B"
    assert out["offers"][1]["breakeven"]["months"] > 0


def test_agent_uses_saved_offers_not_retyped_ones():
    # no offers argument -> the saved page offers, with the page's horizon
    out = agent.run_tool("compare_offers", {}, saved_offers=[A, B], horizon_years=10)
    assert out["horizon_years"] == 10 and [o["name"] for o in out["offers"]] == ["Lender A", "Lender B"]
    assert out["offers"][0]["upfront_cost"] == 3000
    # the model re-types an offer and drops its fees: saved values must fill them back in
    out = agent.run_tool("compare_offers", {"offers": [{"name": "lender a", "rate": 6.5}]}, saved_offers=[A, B])
    a = next(o for o in out["offers"] if o["name"].lower() == "lender a")
    assert a["upfront_cost"] == 3000 and len(out["offers"]) == 2
    # a what-if changes only the field given
    out = agent.run_tool("compare_offers", {"offers": [{"name": "Lender B", "origination_charges": 1500}]}, saved_offers=[A, B])
    b = next(o for o in out["offers"] if o["name"] == "Lender B")
    assert b["upfront_cost"] == 3000 and b["rate"] == 6.25
    assert "error" in agent.run_tool("compare_offers", {})


def test_loan_estimate_sums_sections_b_and_c(monkeypatch):
    text = LE_TEXT + "\nB. Services You Cannot Shop For $1,320\nC. Services You Can Shop For $1,640"
    monkeypatch.setattr(loan_estimate.llm, "chat_json", lambda s, u: {
        "name": "Sample Bank", "loan_amount": 300000, "rate": 6.875, "services_b": 1320, "services_c": 1640})
    assert loan_estimate.extract(_le_pdf(text))["fields"]["services_cost"] == 2960
    monkeypatch.setattr(loan_estimate.llm, "chat_json", lambda s, u: {
        "name": "Sample Bank", "loan_amount": 300000, "rate": 6.875, "services_b": 1320, "services_c": 9999})
    r = loan_estimate.extract(_le_pdf(text))
    assert r["fields"]["services_cost"] == 1320 and r["not_verified"] == ["services_cost"]
