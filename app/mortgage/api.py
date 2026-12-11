"""/api/mortgage/* routes (home financing). Behind the same passphrase gate as the rest of /api."""
from __future__ import annotations

from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app import llm
from app.mortgage import agent, finite, lenders
from app.mortgage.underwriting import compute, implied_dti

router = APIRouter(prefix="/api/mortgage")
RULES = agent.RULES
Program = Literal["conventional", "fha", "va", "usda", "jumbo"]
_MONEY = 20_000_000  # upper bound for any dollar input


def _amt(**kw):
    return Field(None, ge=0, le=_MONEY, **kw)


class Debts(BaseModel):
    model_config = ConfigDict(extra="forbid")
    auto_monthly: float | None = _amt()
    credit_card_min_monthly: float | None = _amt()
    student_loan_monthly: float | None = _amt()
    student_loan_balance: float | None = _amt()
    child_support_monthly: float | None = _amt()
    other_monthly: float | None = _amt()


class Borrower(BaseModel):
    """Same fields as the engine's compute(); rates are decimals except `rate` (annual %)."""
    model_config = ConfigDict(extra="forbid")
    program: Program = "conventional"
    base_income_annual: float | None = _amt()
    variable_income_annual: float | None = _amt()
    self_employed_income_annual: float | None = Field(None, ge=-_MONEY, le=_MONEY)  # can be a loss
    other_taxable_monthly: float | None = _amt()
    nontaxable_monthly: float | None = _amt()
    credit_score: float | None = Field(None, ge=300, le=850)
    down_payment: float | None = _amt()
    rate: float | None = Field(None, gt=0, le=25)
    term_years: Literal[15, 30] | None = None
    first_time_buyer: bool | None = None
    debts: Debts | None = None
    property_tax_rate: float | None = Field(None, ge=0, le=0.1)
    insurance_rate: float | None = Field(None, ge=0, le=0.1)
    hoa_monthly: float | None = _amt()
    closing_cost_pct: float | None = Field(None, ge=0, le=0.2)
    county_loan_limit: float | None = _amt()
    va_first_use: bool | None = None
    va_exempt: bool | None = None
    va_region: Literal["northeast", "midwest", "south", "west"] | None = None
    family_size: int | None = Field(None, ge=1, le=20)
    effective_tax_rate: float | None = Field(None, ge=0, le=0.6)
    sqft: float | None = Field(None, ge=0, le=50_000)
    target_price: float | None = _amt()

    def engine_input(self) -> dict:
        return self.model_dump(exclude_none=True)


class LetterIn(BaseModel):
    borrower: Borrower
    approved_price: float = Field(gt=0, le=_MONEY)


class ChatMsg(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=4000)


class ChatIn(BaseModel):
    messages: list[ChatMsg] = Field(min_length=1, max_length=30)
    calculator_inputs: Borrower | None = None

    @model_validator(mode="after")
    def _ends_with_user(self):
        if self.messages[-1].role != "user":
            raise ValueError("the last message must be from the user")
        if sum(len(m.text) for m in self.messages) > 24_000:
            raise ValueError("conversation is too long; start a new one")
        return self


@router.get("/rules")
def rules():
    """Defaults and limits the calculator form needs (rates, loan limits, program labels)."""
    return {
        "as_of": RULES["as_of"], "market": RULES["market"], "limits": RULES["limits"],
        "defaults": RULES["defaults"], "sources": RULES["sources"],
        "programs": {k: {"label": p["label"], "min_credit": p.get("min_credit_absolute", p["min_credit"]),
                         "min_down_pct": p["min_down_pct"]} for k, p in RULES["programs"].items()},
        "assistant": llm.GEMINI,
    }


@router.post("/preapproval")
def preapproval(body: Borrower):
    try:
        return finite(compute(body.engine_input(), RULES))
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/implied-dti")
def letter(body: LetterIn):
    return finite(implied_dti(body.borrower.engine_input(), body.approved_price, RULES))


@router.get("/counties")
def counties(state: str = Query(min_length=2, max_length=2)):
    try:
        return lenders.counties(state)
    except lenders.LenderLookupError as e:
        raise HTTPException(400, str(e))


@router.get("/lenders")
def find_lenders(state: str = Query(min_length=2, max_length=2), county: str | None = Query(None, max_length=80),
                 program: Program = "conventional", top: int = Query(10, ge=1, le=25)):
    try:
        return finite(lenders.find_lenders(state, county or None, program, top=top))
    except lenders.LenderLookupError as e:
        raise HTTPException(400, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, f"HMDA data service unavailable, try again shortly ({type(e).__name__})")


@router.post("/chat")
def chat(body: ChatIn):
    inputs = body.calculator_inputs.engine_input() if body.calculator_inputs else None
    try:
        return agent.chat([m.model_dump() for m in body.messages], inputs)
    except llm.LLMUnavailable as e:
        raise HTTPException(503, str(e))
