"""/api/mortgage/* routes (home financing). Behind the same passphrase gate as the rest of /api."""
from __future__ import annotations

from typing import Literal

import httpx
from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app import llm
from app.mortgage import agent, finite, followup, lenders, loan_estimate
from app.mortgage import offers as offers_mod
from app.mortgage.underwriting import compute, implied_dti

router = APIRouter(prefix="/api/mortgage")
MAX_LE_BYTES = 10 * 1024 * 1024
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


class Offer(BaseModel):
    """One Loan Estimate. Dollar fields are dollars; rate and apr are annual percent (6.875)."""
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    nmls_id: str | None = Field(None, max_length=20, pattern=r"^\d*$")
    loan_officer: str | None = Field(None, max_length=120, pattern=r"^[^\r\n<>]*$")
    # goes into a mail link, so no whitespace, quotes, commas or semicolons (which could add recipients)
    contact_email: str | None = Field(None, max_length=254, pattern=r"^[^@\s<>,;\"'()\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$")
    program: Program | None = None
    loan_amount: float = Field(gt=0, le=_MONEY)
    rate: float = Field(gt=0, le=25)
    apr: float | None = Field(None, gt=0, le=30)
    term_years: int = Field(30, ge=5, le=40)
    origination_charges: float | None = _amt()
    points: float | None = _amt()
    lender_credits: float | None = _amt()
    services_cost: float | None = _amt()
    monthly_pi: float | None = _amt()
    monthly_mi: float | None = _amt()
    cash_to_close: float | None = Field(None, ge=-_MONEY, le=_MONEY)
    rate_lock_expires: str | None = Field(None, max_length=10, pattern=r"^\d{4}-\d{2}-\d{2}$|^$")
    estimate_date: str | None = Field(None, max_length=10, pattern=r"^\d{4}-\d{2}-\d{2}$|^$")


class OffersIn(BaseModel):
    offers: list[Offer] = Field(min_length=1, max_length=8)
    horizon_years: float = Field(7, ge=1, le=30)


class ChatMsg(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=4000)


class ChatIn(BaseModel):
    messages: list[ChatMsg] = Field(min_length=1, max_length=30)
    calculator_inputs: Borrower | None = None
    offers: list[Offer] | None = Field(None, max_length=8)
    offers_horizon_years: float | None = Field(None, ge=1, le=30)
    thread_id: str | None = Field(None, pattern=r"^[a-z0-9]{8,40}$")    # the browser's outbox; enables email drafting
    buyer_name: str | None = Field(None, max_length=60, pattern=r"^[^\r\n<>\[\]]*$")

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


@router.post("/offers/compare")
def compare_offers(body: OffersIn):
    return finite(offers_mod.compare([o.model_dump(exclude_none=True) for o in body.offers], body.horizon_years))


@router.post("/offers/extract")
async def extract_offer(file: UploadFile = File(...)):
    """Read a Loan Estimate PDF with the AI model. The PDF is processed in memory and not stored."""
    data = await file.read(MAX_LE_BYTES + 1)
    if len(data) > MAX_LE_BYTES or not data.startswith(b"%PDF"):
        raise HTTPException(400, "Upload a Loan Estimate PDF under 10 MB.")
    if not llm.available()["ok"]:
        raise HTTPException(503, "The AI model is offline, so PDFs can't be read right now. Enter the numbers by hand.")
    try:
        return await run_in_threadpool(loan_estimate.extract, data)
    except loan_estimate.NotALoanEstimate as e:
        raise HTTPException(422, str(e))
    except llm.LLMUnavailable as e:
        raise HTTPException(503, str(e))


class DraftIn(BaseModel):
    offer: Offer
    goal: Literal["ask_rate", "lower_rate", "match_offer", "lock", "fees", "reply"]
    note: str | None = Field(None, max_length=600)
    buyer_name: str | None = Field(None, max_length=60, pattern=r"^[^\r\n<>\[\]]*$")
    competing: list[Offer] | None = Field(None, max_length=3)
    name_competitor: bool = False
    lender_message: str | None = Field(None, max_length=6000)


class AnalyzeIn(BaseModel):
    offer: Offer
    reply_text: str = Field(min_length=20, max_length=15000)


@router.post("/followup/draft")
def followup_draft(body: DraftIn):
    """Draft an email to a lender. Never sends anything: the buyer sends it from their own mail account."""
    if body.goal == "reply" and not body.lender_message:
        raise HTTPException(422, "Paste the lender's message you are replying to.")
    return followup.draft(body.offer.model_dump(exclude_none=True), body.goal, body.note, body.buyer_name or None,
                          [c.model_dump(exclude_none=True) for c in body.competing or []], body.name_competitor,
                          body.lender_message)


@router.post("/followup/analyze")
def followup_analyze(body: AnalyzeIn):
    """Read a lender's reply (pasted text) and propose changes to the offer. Nothing is applied here."""
    try:
        return followup.analyze_reply(body.offer.model_dump(exclude_none=True), body.reply_text)
    except llm.LLMUnavailable as e:
        raise HTTPException(503, str(e))


@router.post("/followup/analyze-pdf")
async def followup_analyze_pdf(file: UploadFile = File(...), offer: str = Form(..., max_length=4000)):
    """A revised Loan Estimate PDF from the lender: read it and diff it against the saved offer."""
    try:
        current = Offer.model_validate_json(offer).model_dump(exclude_none=True)
    except ValueError:
        raise HTTPException(422, "The saved offer is incomplete: add the lender, loan amount and rate first.")
    data = await file.read(MAX_LE_BYTES + 1)
    if len(data) > MAX_LE_BYTES or not data.startswith(b"%PDF"):
        raise HTTPException(400, "Upload a Loan Estimate PDF under 10 MB.")
    if not llm.available()["ok"]:
        raise HTTPException(503, "The AI model is offline, so PDFs can't be read right now. Enter the new numbers by hand.")
    try:
        return await run_in_threadpool(followup.analyze_pdf, current, data)
    except loan_estimate.NotALoanEstimate as e:
        raise HTTPException(422, str(e))
    except llm.LLMUnavailable as e:
        raise HTTPException(503, str(e))


@router.post("/chat")
def chat(body: ChatIn):
    inputs = body.calculator_inputs.engine_input() if body.calculator_inputs else None
    offers = [o.model_dump(exclude_none=True) for o in body.offers] if body.offers else None
    try:
        return agent.chat([m.model_dump() for m in body.messages], inputs, offers, body.offers_horizon_years,
                          body.thread_id, body.buyer_name or None)
    except llm.LLMUnavailable as e:
        raise HTTPException(503, str(e))
