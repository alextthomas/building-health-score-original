"""Home-financing assistant on Gemini function calling.

Ported from the mortgage-agent project (agent/agent.py + agent/tools.py), which ran on Ollama.
The model gathers the borrower's details in conversation, then calls the deterministic engine for
every number. It is told never to compute amounts itself.
"""
from __future__ import annotations

import json
import math
import re

from app import llm
from app.mortgage import finite, followup, lenders, mailbox
from app.mortgage import offers as offers_mod
from app.mortgage.underwriting import compute, implied_dti, load_rules

RULES = load_rules()

SYSTEM = """You are the Building Health home-financing assistant. You help home buyers estimate a
mortgage pre-approval, find lenders and compare the Loan Estimates lenders send them.

Rules:
- NEVER calculate loan amounts, payments or ratios yourself. Always call estimate_preapproval and
  report its numbers exactly. If a detail is missing, ask for it, or use the tool defaults and say so.
- Before estimating, you need at least: gross yearly income, monthly debt payments, down payment,
  credit score (a range is fine) and loan type if they know it (VA if they served). Ask for missing
  items in one short message.
- Present the TYPICAL outcome first, then the conservative-to-maximum range, the monthly payment,
  and the "binding" reason in plain words. Translate the codes and never show them: back_dti = "your
  total monthly debts hit the debt-to-income limit", front_dti = "the house payment hit the housing
  limit", down_payment = "your down payment caps the price", loan_limit = "the loan limit",
  va_residual = "VA residual income", credit_score = "the credit score minimum".
- For lenders, call find_lenders with the state and county and the loan program. Say the list comes
  from public HMDA lending records, show application volume and denial rate, and tell them to verify
  the loan officer on NMLS Consumer Access and to compare Loan Estimates from at least three lenders.
- To compare lender offers, call compare_offers. Lead with which offer costs least over the time they
  expect to keep the loan, then explain the trade-off (points and upfront cost vs monthly payment, using
  the break-even months), and repeat any warnings. Remind them to check each loan officer's license on
  NMLS Consumer Access.
- This is an estimate, not a loan offer or financial advice. A lender's pre-approval depends on the
  verified credit report, income documents and reserves.
- Fair lending: never ask about or use race, ethnicity, religion, sex, familial status, disability or
  national origin, and never describe neighborhoods or their residents.
- Be brief and warm. Use dollar amounts rounded to the nearest dollar; credit scores and percentages are
  not dollar amounts (write "720 credit score", not "$720"). Plain text only, no tables."""

_DEBT_PROPS = {k: {"type": "number"} for k in (
    "auto_monthly", "credit_card_min_monthly", "student_loan_monthly", "student_loan_balance",
    "child_support_monthly", "other_monthly")}
_PROGRAMS = ["conventional", "fha", "va", "usda", "jumbo"]

BORROWER = {"type": "object", "required": ["base_income_annual"], "properties": {
    "program": {"type": "string", "enum": _PROGRAMS},
    "base_income_annual": {"type": "number", "description": "Gross yearly salary, all borrowers combined"},
    "variable_income_annual": {"type": "number", "description": "2-year average bonus/overtime/commission"},
    "self_employed_income_annual": {"type": "number", "description": "2-year average net self-employment income"},
    "nontaxable_monthly": {"type": "number"},
    "other_taxable_monthly": {"type": "number"},
    "credit_score": {"type": "number"},
    "down_payment": {"type": "number", "description": "Dollars"},
    "rate": {"type": "number", "description": "Annual interest rate in percent, e.g. 7.21"},
    "term_years": {"type": "integer", "description": "15 or 30"},
    "first_time_buyer": {"type": "boolean"},
    "debts": {"type": "object", "properties": _DEBT_PROPS},
    "property_tax_rate": {"type": "number", "description": "Decimal, e.g. 0.011 for 1.1%"},
    "insurance_rate": {"type": "number", "description": "Decimal per year of home price"},
    "hoa_monthly": {"type": "number"},
    "county_loan_limit": {"type": "number"},
    "target_price": {"type": "number", "description": "Optional: check whether this price qualifies"},
    "va_first_use": {"type": "boolean"}, "va_exempt": {"type": "boolean"},
    "va_region": {"type": "string", "enum": ["northeast", "midwest", "south", "west"]},
    "family_size": {"type": "integer"},
}}

OFFER = {"type": "object", "required": ["name"], "properties": {
    "name": {"type": "string", "description": "Lender name"},
    "loan_amount": {"type": "number"}, "rate": {"type": "number", "description": "Percent, e.g. 6.875"},
    "apr": {"type": "number"}, "term_years": {"type": "integer"},
    "program": {"type": "string", "enum": _PROGRAMS},
    "origination_charges": {"type": "number", "description": "Loan Estimate page 2 section A total, includes points"},
    "points": {"type": "number", "description": "Dollars"},
    "lender_credits": {"type": "number"}, "services_cost": {"type": "number", "description": "Sections B + C"},
    "monthly_pi": {"type": "number"}, "monthly_mi": {"type": "number"}, "cash_to_close": {"type": "number"},
    "rate_lock_expires": {"type": "string", "description": "YYYY-MM-DD"},
    "estimate_date": {"type": "string", "description": "YYYY-MM-DD"},
}}

TOOLS = [
    {"name": "estimate_preapproval",
     "description": "Compute the home price a lender would likely pre-approve, using agency underwriting rules "
                    "(DTI limits, mortgage insurance, program fees, loan limits). Returns conservative, typical "
                    "and maximum outcomes. Call this for ANY question about how much someone can borrow or afford.",
     "parameters": BORROWER},
    {"name": "find_lenders",
     "description": "List mortgage lenders with the most home-purchase applications for a loan program in a US "
                    "county, from public HMDA records, with each lender's denial rate. Use when the user wants "
                    "lender suggestions.",
     "parameters": {"type": "object", "required": ["state"], "properties": {
         "state": {"type": "string", "description": "Two-letter state code"},
         "county": {"type": "string", "description": "County name, e.g. Greenville"},
         "program": {"type": "string", "enum": _PROGRAMS},
         "top": {"type": "integer"},
     }}},
    {"name": "compare_offers",
     "description": "Compare Loan Estimates from different lenders: cost over 5 years and over a chosen number of "
                    "years, lowest rate/APR/upfront cost, break-even months for paying points, and warnings. Call this "
                    "for ANY question about which offer is cheaper or better.",
     "parameters": {"type": "object", "properties": {
         "offers": {"type": "array", "items": OFFER,
                    "description": "Leave out to use the offers the user saved on the page. For a what-if, pass only the "
                                   "lender name and the fields that change; saved values fill in the rest."},
         "horizon_years": {"type": "number", "description": "How long they expect to keep the loan, in years (default 7)"},
     }}},
    {"name": "check_lender_letter",
     "description": "Given the borrower's details and the price on a real pre-approval letter, return the "
                    "debt-to-income ratio that lender used.",
     "parameters": {"type": "object", "required": ["borrower", "approved_price"], "properties": {
         "borrower": BORROWER,
         "approved_price": {"type": "number"},
     }}},
]


FOLLOW_GOALS = ("ask_rate", "lower_rate", "match_offer", "lock", "fees")

PROPOSE_TOOL = {
    "name": "propose_email",
    "description": "Write a DRAFT email to a lender for the user to review. It does NOT send anything: the user must "
                   "read the draft and press Send themselves. Use kind=quote_request to ask a lender for a rate quote or "
                   "Loan Estimate for the user's scenario, and kind=follow_up to write about a Loan Estimate the user "
                   "saved on the page.",
    "parameters": {"type": "object", "required": ["kind", "lender_name", "to_email"], "properties": {
        "kind": {"type": "string", "enum": ["quote_request", "follow_up"]},
        "lender_name": {"type": "string"},
        "to_email": {"type": "string", "description": "The lender's email address, exactly as the user gave it"},
        "goal": {"type": "string", "enum": list(FOLLOW_GOALS), "description": "follow_up only (default ask_rate)"},
        "target_price": {"type": "number", "description": "quote_request: the home price to ask about"},
        "down_payment": {"type": "number", "description": "quote_request: dollars (defaults to the calculator's)"},
        "program": {"type": "string", "enum": _PROGRAMS}, "term_years": {"type": "integer", "description": "15 or 30"},
        "credit_score": {"type": "number"},
        "note": {"type": "string", "description": "Something the user wants said, in their words"},
    }},
}

EMAIL_RULES = """

Emailing a lender:
- You can draft an email with propose_email, but you can NEVER send one. A draft goes out only when the user presses
  Send on the draft card, after reading it.
- Use kind=quote_request to ask a lender for a rate quote or Loan Estimate for the user's scenario, and kind=follow_up
  for a lender whose Loan Estimate the user saved on the page. Before a quote request, give the estimate
  (estimate_preapproval) and agree the home price (the typical approval is a good default) and the down payment.
- You need the lender's name and the email address the user gives you. NEVER guess, invent or look up an email
  address; if you don't have one, ask.
- After propose_email succeeds, say the draft is ready below for review and that it is NOT sent yet. Never say or
  imply an email was sent. Don't repeat the whole email; say in a sentence what it asks for.
- An email may share only the scenario figures (price, down payment, loan amount, loan type, credit score range).
  Never put income, debts, Social Security numbers, bank details or the user's address in an email."""


def _num(v):
    try:
        n = float(v)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


def _find_offer(offers: list[dict], name: str) -> dict | None:
    want = str(name or "").strip().lower()
    if not want:
        return None
    exact = [o for o in offers if str(o.get("name", "")).strip().lower() == want]
    if exact:
        return exact[0]
    part = [o for o in offers if want in str(o.get("name", "")).lower() or str(o.get("name", "")).lower() in want]
    return part[0] if len(part) == 1 else None


def _propose_email(args: dict, ctx: dict) -> dict:
    """Create a draft in the outbox. Nothing is sent: only the user's Send button (a separate API call) can do that."""
    to = str(args.get("to_email") or "").strip()
    lender = re.sub(r"\s+", " ", str(args.get("lender_name") or "")).strip()[:120]
    if not lender:
        return {"error": "Ask the user which lender the email is for."}
    try:
        mailbox.POLICY.check(to)
    except mailbox.MailError:
        return {"error": "That isn't a valid email address. Ask the user for the lender's email address; never guess one."}
    kind = args.get("kind")
    note = str(args.get("note") or "").strip()[:600] or None
    buyer = ctx.get("buyer_name")

    if kind == "follow_up":
        offers = ctx.get("offers") or []
        offer = _find_offer(offers, lender)
        if not offer:
            return {"error": f"There is no saved Loan Estimate for {lender}. Ask the user to add it to the comparison, "
                             "or use kind=quote_request."}
        goal = args.get("goal") or "ask_rate"
        if goal not in FOLLOW_GOALS:
            return {"error": f"goal must be one of {', '.join(FOLLOW_GOALS)}."}
        competing = None
        if goal == "match_offer":
            competing = [o for o in offers if o is not offer][:1]
            if not competing:
                return {"error": "Matching another offer needs a second saved Loan Estimate."}
        d = followup.draft(offer, goal, note, buyer, competing, False)
        context = {"kind": "follow_up", "offer": offer, "goal": goal}
    elif kind == "quote_request":
        calc = ctx.get("calculator_inputs") or {}
        price = _num(args.get("target_price"))
        if not price or not 0 < price <= 20_000_000:
            return {"error": "Ask the user which home price the quote should be for (the typical approval is a good default)."}
        down = _num(args.get("down_payment"))
        if down is None:
            down = _num(calc.get("down_payment"))
        if down is None or not 0 <= down < price:
            return {"error": "Ask the user how much they plan to put down (it must be less than the price)."}
        program = args.get("program") or calc.get("program") or "conventional"
        program = program if program in _PROGRAMS else "conventional"
        term = int(_num(args.get("term_years") or calc.get("term_years")) or 30)
        term = term if term in (15, 30) else 30
        credit = _num(args.get("credit_score")) or _num(calc.get("credit_score"))
        credit = int(credit) if credit and 300 <= credit <= 850 else None
        loan = price - down
        scenario = {"price": price, "down_payment": down, "down_pct": round(down / price * 100, 1), "loan_amount": loan,
                    "program": program, "term_years": term, "credit_score": credit}
        d = followup.draft_quote_request(scenario, lender, note, buyer)
        context = {"kind": "quote_request", "scenario": scenario,
                   "offer": {"name": lender, "loan_amount": loan, "term_years": term, "program": program}}
    else:
        return {"error": "kind must be quote_request or follow_up."}

    try:
        p = mailbox.create_proposal(ctx["thread"], kind=kind, to=to, lender=lender, subject=d["subject"], body=d["body"],
                                    source=d["source"], note=d["note"], context=context)
    except mailbox.MailError as e:
        return {"error": e.message}
    ctx["proposals"].append(p["id"])
    return {"proposal_id": p["id"], "status": "draft_ready_awaiting_user_confirmation", "sent": False, "to": to,
            "subject": p["subject"], "body": p["body"], "placeholders": p["placeholders"],
            "next": "The email has NOT been sent and you cannot send it. Tell the user the draft is ready below, that they "
                    "should read it, and that it goes out only when they press Send."}


def _slim(result: dict) -> dict:
    """Keep the tool result small so the model doesn't lose the thread."""
    keep = ("max_price", "total_loan", "down_payment", "ltv", "upfront_fee", "mi_rate", "payment",
            "front_dti", "back_dti", "back_limit", "front_limit", "binding", "cash_to_close_estimate",
            "residual_income", "residual_required")
    return {
        "program": result["program_label"], "rules_as_of": result["as_of"],
        "qualifying_monthly_income": round(result["income"]["total"], 2),
        "monthly_debts_counted": round(result["debts"]["total"], 2),
        "scenarios": {k: {f: (round(v, 4) if isinstance(v, float) else v) for f, v in s.items() if f in keep}
                      for k, s in result["scenarios"].items()},
        "target": result["target"], "warnings": result["warnings"],
    }


def _slim_offers(r: dict) -> dict:
    names = [o.get("name") for o in r["offers"]]
    rd = lambda v: round(v) if isinstance(v, float) else v  # noqa: E731
    return {
        "horizon_years": r["horizon_years"], "method": r["method"], "warnings": r["warnings"],
        "best": {k: names[i] for k, i in r["best"].items()},
        "offers": [{
            "name": o.get("name"), "rate": o["rate"], "apr": o.get("apr"), "loan_amount": rd(o["loan_amount"]),
            "monthly_pi": rd(o["monthly_pi"]), "monthly_mi": rd(o["monthly_mi"]), "upfront_cost": rd(o["upfront_cost"]),
            "cost_5yr": rd(o["cost_5yr"]["total_cost"]), "cost_horizon": rd(o["cost_horizon"]["total_cost"]),
            "breakeven": o.get("breakeven"), "lock_days_left": o.get("lock_days_left"), "flags": o["flags"],
        } for o in r["offers"]],
    }


def _merge_offers(saved: list[dict], given: list[dict]) -> list[dict]:
    """Saved page offers are the source of truth; the model's offers only override fields (what-ifs) or add
    new lenders. This stops the model from silently dropping fields when it re-types an offer."""
    if not given:
        return [dict(o) for o in saved]
    by_name = {str(o.get("name", "")).strip().lower(): o for o in saved}
    out, used = [], set()
    for g in given:
        key = str(g.get("name", "")).strip().lower()
        base = by_name.get(key, {})
        used.add(key)
        out.append({**base, **{k: v for k, v in g.items() if v is not None}})
    # keep saved offers the model didn't mention, so a what-if still compares against all of them
    out += [dict(o) for k, o in by_name.items() if k not in used]
    return out


def run_tool(name: str, args: dict, saved_offers: list[dict] | None = None, horizon_years: float | None = None,
             ctx: dict | None = None) -> dict:
    try:
        if name == "estimate_preapproval":
            return finite(_slim(compute(args, RULES)))
        if name == "find_lenders":
            return finite(lenders.find_lenders(args["state"], args.get("county"),
                                               args.get("program", "conventional"), top=int(args.get("top", 8))))
        if name == "compare_offers":
            chosen = _merge_offers(saved_offers or [], args.get("offers") or [])
            if not chosen:
                return {"error": "No offers to compare. Ask the user for each lender's loan amount, rate, APR and fees."}
            years = float(args.get("horizon_years") or horizon_years or 7)
            return finite(_slim_offers(offers_mod.compare(chosen, years)))
        if name == "propose_email":
            if not ctx:
                return {"error": "Email drafting isn't available in this chat."}
            return _propose_email(args, ctx)
        if name == "check_lender_letter":
            r = implied_dti(args["borrower"], float(args["approved_price"]), RULES)
            return finite({k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()})
        return {"error": f"unknown tool {name}"}
    except Exception as e:  # noqa: BLE001 - report to the model instead of crashing the chat
        return {"error": f"{type(e).__name__}: {e}"}


def chat(history: list[dict], calculator_inputs: dict | None = None, offers: list[dict] | None = None,
         horizon_years: float | None = None, thread_id: str | None = None, buyer_name: str | None = None) -> dict:
    """history: [{"role": "user"|"assistant", "text"}] ending with the user's message."""
    # lender contact details stay in the browser; they are not needed to compare offers
    offers = [{k: v for k, v in o.items() if k not in ("contact_email", "loan_officer")} for o in offers] if offers else offers
    system = SYSTEM
    if calculator_inputs:
        system += ("\n\nThe user's calculator on this page currently has these inputs (same fields as "
                   "estimate_preapproval). Use them for questions about 'my' numbers unless the user gives "
                   "different ones, and say which values you used:\n" + json.dumps(calculator_inputs))
    if offers:
        system += ("\n\nThe user has saved these Loan Estimates in the offer comparison on this page"
                   + (f" and expects to keep the loan about {horizon_years:g} years" if horizon_years else "")
                   + ". For questions about their offers, call compare_offers WITHOUT the offers argument; the saved "
                   "offers are used automatically. Only pass offers for a what-if (name plus the changed fields). "
                   "Use the tool's numbers, including mortgage insurance in the monthly payment:\n" + json.dumps(offers))
    tools, ctx = TOOLS, None
    if thread_id:   # the drafting tool exists only when the browser has an outbox to put drafts in
        ctx = {"thread": thread_id, "calculator_inputs": calculator_inputs, "offers": offers or [],
               "buyer_name": (buyer_name or "").strip() or None, "proposals": []}
        tools = TOOLS + [PROPOSE_TOOL]
        system += EMAIL_RULES
    reply, used = llm.tool_chat(system, history, tools, lambda n, a: run_tool(n, a, offers, horizon_years, ctx))
    return {"reply": tidy(reply), "tools_used": [u["name"] for u in used], "proposals": ctx["proposals"] if ctx else []}


_CENTS = re.compile(r"\$(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})\b")
_SCORE = re.compile(r"\$(\d{3})(\s+(?:FICO\s+)?credit\s+score)", re.I)


def tidy(text: str) -> str:
    """Formatting the model doesn't reliably follow: whole dollars, and no '$' on credit scores."""
    def whole(m):
        v = float(m.group(1).replace(",", "") + "." + m.group(2))
        return f"${math.floor(v + 0.5):,}"
    return _SCORE.sub(r"\1\2", _CENTS.sub(whole, text))
