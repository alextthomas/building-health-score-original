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
from app.mortgage import finite, lenders
from app.mortgage.underwriting import compute, implied_dti, load_rules

RULES = load_rules()

SYSTEM = """You are the Building Health home-financing assistant. You help home buyers estimate a
mortgage pre-approval and find lenders.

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
    {"name": "check_lender_letter",
     "description": "Given the borrower's details and the price on a real pre-approval letter, return the "
                    "debt-to-income ratio that lender used.",
     "parameters": {"type": "object", "required": ["borrower", "approved_price"], "properties": {
         "borrower": BORROWER,
         "approved_price": {"type": "number"},
     }}},
]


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


def run_tool(name: str, args: dict) -> dict:
    try:
        if name == "estimate_preapproval":
            return finite(_slim(compute(args, RULES)))
        if name == "find_lenders":
            return finite(lenders.find_lenders(args["state"], args.get("county"),
                                               args.get("program", "conventional"), top=int(args.get("top", 8))))
        if name == "check_lender_letter":
            r = implied_dti(args["borrower"], float(args["approved_price"]), RULES)
            return finite({k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()})
        return {"error": f"unknown tool {name}"}
    except Exception as e:  # noqa: BLE001 - report to the model instead of crashing the chat
        return {"error": f"{type(e).__name__}: {e}"}


def chat(history: list[dict], calculator_inputs: dict | None = None) -> dict:
    """history: [{"role": "user"|"assistant", "text"}] ending with the user's message."""
    system = SYSTEM
    if calculator_inputs:
        system += ("\n\nThe user's calculator on this page currently has these inputs (same fields as "
                   "estimate_preapproval). Use them for questions about 'my' numbers unless the user gives "
                   "different ones, and say which values you used:\n" + json.dumps(calculator_inputs))
    reply, used = llm.tool_chat(system, history, TOOLS, run_tool)
    return {"reply": tidy(reply), "tools_used": [u["name"] for u in used]}


_CENTS = re.compile(r"\$(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})\b")
_SCORE = re.compile(r"\$(\d{3})(\s+(?:FICO\s+)?credit\s+score)", re.I)


def tidy(text: str) -> str:
    """Formatting the model doesn't reliably follow: whole dollars, and no '$' on credit scores."""
    def whole(m):
        v = float(m.group(1).replace(",", "") + "." + m.group(2))
        return f"${math.floor(v + 0.5):,}"
    return _SCORE.sub(r"\1\2", _CENTS.sub(whole, text))
