"""Outbox for lender emails. DEMO ONLY: nothing here delivers email to anyone.

Flow: the assistant proposes an email -> the user reads it and confirms -> a short hold lets the user undo ->
a background worker "sends" it -> a simulated lender replies -> the reply is read and offered to the user.

What makes it safe to demo with an allow-all recipient policy:
- The only transport is DemoTransport, which records the email and delivers it nowhere.
- config.py refuses to start with any BHS_MAIL_MODE other than "demo", and policy_for()/transport_for() raise
  for anything else, so the demo assumptions can't be carried into real sending by accident.

What stays strict even in the demo (these are the product's safeguards, not demo shortcuts):
- Only the user's confirmation moves a draft to "queued". The assistant can create drafts and nothing else.
- A confirmation is bound to a hash of the exact recipient, subject and body. Any edit means confirming again.
- Drafts with [placeholders] left in can't be confirmed.
- Per-conversation hourly send limit, an undo hold, idempotent confirm (no double sends), an audit trail.

State lives in one JSON file per browser conversation under data/mailbox/ (gitignored). A future real transport
(Amazon SES) should send outside the lock and needs user accounts, a verified domain and a recipient allow-list.
"""
from __future__ import annotations

import copy
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Protocol

from app.mortgage import followup
from config import DATA_DIR, MAIL_DEMO_REPLY_S, MAIL_HOLD_S, MAIL_MODE

log = logging.getLogger("bhs.mail")

MAIL_DIR = DATA_DIR / "mailbox"
HOLD_S = MAIL_HOLD_S                 # undo window between Send and delivery
REPLY_S = MAIL_DEMO_REPLY_S          # how long the simulated lender takes to answer
MAX_SENDS_PER_HOUR = 10              # per conversation
MAX_PROPOSALS = 50                   # per conversation
WORKER_ENABLED = True                # tests turn the background thread off and call tick() themselves

THREAD_RE = re.compile(r"^[a-z0-9]{8,40}$")
EMAIL_RE = re.compile(r"^[^@\s<>,;\"'()\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$")
_PLACEHOLDER = re.compile(r"\[[^\]\n]{1,40}\]")

KINDS = ("quote_request", "follow_up")
SCENARIOS = {
    "friendly": "Offers a lower rate",
    "decline": "Can't improve the offer",
    "asks_info": "Asks for documents",
    "suspicious": "Sends a suspicious message (wire request)",
}
_STATUS_WORDS = {"queued": "waiting to be sent", "sent": "sent", "cancelled": "cancelled", "failed": "unsuccessful"}


class MailError(Exception):
    """A problem the user can be told about. `code` is the HTTP status the API should answer with."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------- recipient policy and transport (demo only)

class AllowAllPolicy:
    """DEMO ONLY. Accepts any single well-formed address, because the demo transport delivers nothing."""
    name = "allow-all (demo)"

    def check(self, to: str) -> None:
        if not isinstance(to, str) or len(to) > 254 or not EMAIL_RE.fullmatch(to):
            raise MailError(422, "Enter one valid email address.")


class Transport(Protocol):
    name: str

    def send(self, proposal: dict) -> dict: ...


class DemoTransport:
    """Records the email and delivers it nowhere."""
    name = "demo (nothing is delivered)"

    def __init__(self) -> None:
        self.sent: list[str] = []

    def send(self, proposal: dict) -> dict:
        self.sent.append(proposal["id"])
        return {"message_id": f"<demo-{proposal['id']}@demo.invalid>", "delivered": False}


def policy_for(mode: str):
    if mode == "demo":
        return AllowAllPolicy()
    raise RuntimeError(f"No recipient policy exists for mail mode {mode!r}. Allow-all is for the demo only; "
                       "real sending needs a recipient allow-list first.")


def transport_for(mode: str) -> Transport:
    if mode == "demo":
        return DemoTransport()
    raise RuntimeError(f"No mail transport exists for mode {mode!r}.")


POLICY = policy_for(MAIL_MODE)
TRANSPORT = transport_for(MAIL_MODE)


# ---------------------------------------------------------------- storage

_lock = threading.RLock()
_idle: dict[str, tuple[int, int]] = {}   # thread -> (mtime_ns, size) when last seen with nothing to do


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def _ts(s: str) -> datetime:
    return datetime.fromisoformat(s)


def _path(thread: str):
    if not isinstance(thread, str) or not THREAD_RE.fullmatch(thread):
        raise MailError(400, "Invalid conversation id.")
    return MAIL_DIR / f"{thread}.json"


def _load(thread: str) -> dict:
    try:
        d = json.loads(_path(thread).read_text(encoding="utf-8"))
        return d if isinstance(d.get("proposals"), list) else {"proposals": []}
    except FileNotFoundError:
        return {"proposals": []}
    except (json.JSONDecodeError, OSError):
        log.warning("Mailbox file for %s is unreadable; treating it as empty", thread)
        return {"proposals": []}


def _save(thread: str, data: dict) -> None:
    MAIL_DIR.mkdir(parents=True, exist_ok=True)
    path = _path(thread)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    for attempt in range(4):        # Windows can briefly refuse a replace while a scanner has the file open
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 3:
                raise
            time.sleep(0.05)


def _threads() -> list[str]:
    return [f.stem for f in MAIL_DIR.glob("*.json") if THREAD_RE.fullmatch(f.stem)]


def _find(d: dict, pid: str) -> dict:
    for p in d["proposals"]:
        if p["id"] == pid:
            return p
    raise MailError(404, "That email draft wasn't found.")


def _event(p: dict, what: str, now: datetime) -> None:
    p.setdefault("events", []).append({"at": _iso(now), "what": what})
    del p["events"][:-40]


def _hash(to: str, subject: str, body: str) -> str:
    return hashlib.sha256(json.dumps([to, subject, body], ensure_ascii=False).encode("utf-8")).hexdigest()


def placeholders(subject: str, body: str) -> list[str]:
    return sorted(set(_PLACEHOLDER.findall(subject + "\n" + body)))


def _clean_subject(s: str) -> str:
    s = re.sub(r"\s+", " ", str(s)).strip()
    if not 3 <= len(s) <= 150:
        raise MailError(422, "The subject must be 3 to 150 characters.")
    return s


def _clean_body(b: str) -> str:
    b = str(b).replace("\r\n", "\n").replace("\r", "\n").strip()
    if not 20 <= len(b) <= 4000:
        raise MailError(422, "The message must be 20 to 4,000 characters.")
    return b


def public(p: dict) -> dict:
    """What the browser sees."""
    out = copy.deepcopy(p)
    out.pop("confirmed_hash", None)
    out["placeholders"] = placeholders(p["subject"], p["body"])
    return out


def status() -> dict:
    return {"mode": MAIL_MODE, "demo": MAIL_MODE == "demo", "recipient_policy": POLICY.name, "transport": TRANSPORT.name,
            "hold_seconds": HOLD_S, "reply_delay_seconds": REPLY_S, "max_sends_per_hour": MAX_SENDS_PER_HOUR,
            "scenarios": SCENARIOS}


# ---------------------------------------------------------------- user-facing operations

def create_proposal(thread: str, *, kind: str, to: str, lender: str, subject: str, body: str, source: str = "template",
                    note: str | None = None, context: dict | None = None, now: datetime | None = None) -> dict:
    """Create a draft. This is the only thing the assistant can do: a draft is never sent until the user confirms."""
    now = now or _now()
    if kind not in KINDS:
        raise MailError(422, f"Unknown email kind {kind!r}.")
    POLICY.check(to)
    subject, body = _clean_subject(subject), _clean_body(body)
    with _lock:
        d = _load(thread)
        if len(d["proposals"]) >= MAX_PROPOSALS:
            raise MailError(429, "There are too many drafts in this conversation. Delete some first.")
        p = {
            "id": "p_" + secrets.token_hex(6), "thread": thread, "kind": kind, "created_at": _iso(now),
            "lender": re.sub(r"\s+", " ", str(lender)).strip()[:120] or "Lender", "to": to,
            "subject": subject, "body": body, "content_hash": _hash(to, subject, body), "source": source, "note": note,
            "status": "proposed", "context": context or {}, "replies": [], "demo": {}, "events": [],
        }
        _event(p, "drafted by the assistant (not sent)", now)
        d["proposals"].append(p)
        _save(thread, d)
    ensure_worker()
    return public(p)


def list_proposals(thread: str) -> list[dict]:
    ensure_worker()
    with _lock:
        return [public(p) for p in _load(thread)["proposals"]]


def get(thread: str, pid: str) -> dict:
    with _lock:
        return public(_find(_load(thread), pid))


def edit(thread: str, pid: str, *, to: str | None = None, subject: str | None = None, body: str | None = None,
         now: datetime | None = None) -> dict:
    now = now or _now()
    with _lock:
        d = _load(thread)
        p = _find(d, pid)
        if p["status"] != "proposed":
            raise MailError(409, f"This email is {_STATUS_WORDS.get(p['status'], p['status'])} and can't be edited.")
        if to is not None:
            POLICY.check(to)
            p["to"] = to
        if subject is not None:
            p["subject"] = _clean_subject(subject)
        if body is not None:
            p["body"] = _clean_body(body)
        p["content_hash"] = _hash(p["to"], p["subject"], p["body"])
        _event(p, "edited by you", now)
        _save(thread, d)
        return public(p)


def confirm(thread: str, pid: str, content_hash: str, demo_scenario: str = "friendly", now: datetime | None = None) -> dict:
    """The user pressed Send. Queue the email for the background worker, after the undo hold."""
    now = now or _now()
    if demo_scenario not in SCENARIOS:
        raise MailError(422, "Unknown demo reply type.")
    with _lock:
        d = _load(thread)
        p = _find(d, pid)
        hash_ok = isinstance(content_hash, str) and hmac.compare_digest(content_hash, p["content_hash"])
        if p["status"] in ("queued", "sent") and hash_ok and p.get("confirmed_hash") == content_hash:
            return public(p)                                    # a double click or a retry: never send twice
        if p["status"] != "proposed":
            raise MailError(409, f"This email is already {_STATUS_WORDS.get(p['status'], p['status'])}.")
        if not hash_ok:
            raise MailError(409, "The draft changed since you looked at it. Review it again before sending.")
        left = placeholders(p["subject"], p["body"])
        if left:
            raise MailError(422, f"Replace {', '.join(left)} before sending.")
        POLICY.check(p["to"])
        recent = sum(1 for q in d["proposals"] if q.get("confirmed_at") and _ts(q["confirmed_at"]) > now - timedelta(hours=1))
        if recent >= MAX_SENDS_PER_HOUR:
            raise MailError(429, f"You've sent {MAX_SENDS_PER_HOUR} emails in the last hour. Try again later.")
        p.update(status="queued", confirmed_at=_iso(now), confirmed_hash=content_hash,
                 send_at=_iso(now + timedelta(seconds=HOLD_S)), demo={"scenario": demo_scenario})
        _event(p, f"you confirmed it; it goes out in {HOLD_S:g}s unless you undo", now)
        _save(thread, d)
        out = public(p)
    ensure_worker()
    return out


def cancel(thread: str, pid: str, now: datetime | None = None) -> dict:
    """Discard a draft, or undo a confirmed email while it's still in the hold."""
    now = now or _now()
    with _lock:
        d = _load(thread)
        p = _find(d, pid)
        if p["status"] == "cancelled":
            return public(p)
        if p["status"] == "proposed":
            what = "discarded by you"
        elif p["status"] == "queued" and now < _ts(p["send_at"]):
            what = "undone by you before it went out"
        else:
            raise MailError(409, f"It's too late: this email is already {_STATUS_WORDS.get(p['status'], p['status'])}.")
        p.update(status="cancelled", cancelled_at=_iso(now))
        _event(p, what, now)
        _save(thread, d)
        return public(p)


def mark_applied(thread: str, pid: str, rid: str, now: datetime | None = None) -> dict:
    now = now or _now()
    with _lock:
        d = _load(thread)
        p = _find(d, pid)
        r = next((r for r in p["replies"] if r["id"] == rid), None)
        if not r:
            raise MailError(404, "That reply wasn't found.")
        if not r.get("applied"):
            r["applied"] = True
            _event(p, "you applied the reply's terms to your offers", now)
            _save(thread, d)
        return public(p)


def delete_thread(thread: str) -> int:
    with _lock:
        n = len(_load(thread)["proposals"])
        _path(thread).unlink(missing_ok=True)
        _idle.pop(thread, None)
        return n


# ---------------------------------------------------------------- background worker

def _needs_work(p: dict) -> bool:
    return p["status"] == "queued" or (p["status"] == "sent" and not p["replies"] and bool(p.get("demo", {}).get("reply_due_at")))


def _send_due(thread: str, now: datetime) -> int:
    sent = 0
    with _lock:
        d = _load(thread)
        changed = False
        for p in d["proposals"]:
            if p["status"] != "queued" or _ts(p["send_at"]) > now:
                continue
            changed = True
            if p.get("confirmed_hash") != _hash(p["to"], p["subject"], p["body"]):
                p.update(status="failed", error="The email changed after you confirmed it, so it was not sent.")
                _event(p, "blocked: the content changed after confirmation", now)
                continue
            try:
                info = TRANSPORT.send(p)
            except Exception as e:  # noqa: BLE001 - one bad send must not stop the worker
                log.exception("send failed for %s", p["id"])
                p.update(status="failed", error=f"Sending failed ({type(e).__name__}).")
                _event(p, "sending failed", now)
                continue
            p.update(status="sent", sent_at=_iso(now), message_id=info.get("message_id"))
            if MAIL_MODE == "demo":
                p["demo"]["reply_due_at"] = _iso(now + timedelta(seconds=REPLY_S))
            _event(p, "sent in the background (demo: nothing was delivered)", now)
            sent += 1
        if changed:
            _save(thread, d)
    return sent


def _replies_due(thread: str, now: datetime) -> int:
    with _lock:
        due = [copy.deepcopy(p) for p in _load(thread)["proposals"]
               if p["status"] == "sent" and not p["replies"] and p.get("demo", {}).get("reply_due_at")
               and _ts(p["demo"]["reply_due_at"]) <= now]
    n = 0
    for p in due:
        msg = demo_lender_reply(p, now)
        analysis, err = _analyze(p, msg["body"])          # may call the AI model, so it runs outside the lock
        with _lock:
            d = _load(thread)
            q = next((x for x in d["proposals"] if x["id"] == p["id"]), None)
            if q is None or q["replies"]:
                continue
            q["replies"].append({"id": "r_" + secrets.token_hex(6), "received_at": _iso(now), "from": q["to"],
                                 "subject": msg["subject"], "body": msg["body"], "analysis": analysis,
                                 "analysis_error": err, "applied": False})
            q["demo"]["reply_due_at"] = None
            _event(q, "the simulated lender replied", now)
            _save(thread, d)
            n += 1
    return n


def tick(now: datetime | None = None) -> int:
    """One pass of the worker: send what's due, then deliver due simulated replies. Returns the number of actions."""
    now = now or _now()
    done = 0
    for thread in _threads():
        path = _path(thread)
        try:
            st = path.stat()
        except FileNotFoundError:
            continue
        if _idle.get(thread) == (st.st_mtime_ns, st.st_size):
            continue
        done += _send_due(thread, now)
        done += _replies_due(thread, now)
        with _lock:
            if not any(_needs_work(p) for p in _load(thread)["proposals"]):
                try:
                    st = path.stat()
                    _idle[thread] = (st.st_mtime_ns, st.st_size)
                except FileNotFoundError:
                    _idle.pop(thread, None)
    return done


_wlock = threading.Lock()
_worker: threading.Thread | None = None


def _loop() -> None:
    while True:
        try:
            tick()
        except Exception:  # noqa: BLE001
            log.exception("mailbox worker pass failed")
        time.sleep(1.0)


def ensure_worker() -> None:
    global _worker
    if not WORKER_ENABLED:
        return
    with _wlock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_loop, name="mailbox-worker", daemon=True)
            _worker.start()


# ---------------------------------------------------------------- the simulated lender

@lru_cache(maxsize=1)
def _rules() -> dict:
    from app.mortgage.underwriting import load_rules
    return load_rules()


def _g(x: float) -> str:
    return f"{x:g}"


def demo_lender_reply(p: dict, now: datetime | None = None) -> dict:
    """What the simulated lender writes back. Deterministic, so demos and tests are repeatable."""
    now = now or _now()
    scenario = (p.get("demo") or {}).get("scenario", "friendly")
    offer = (p.get("context") or {}).get("offer") or {}
    lender = p.get("lender") or "Lender"
    loan = float(offer.get("loan_amount") or 0)
    term = int(offer.get("term_years") or 30)
    program = str(offer.get("program") or "conventional")
    prog_label = program.upper() if program in ("fha", "va", "usda") else program
    lock = now + timedelta(days=14)
    lock_txt = f"{lock.strftime('%B')} {lock.day}"

    if p.get("kind") == "follow_up" and offer.get("rate"):
        rate = round(max(float(offer["rate"]) - 0.25, 0.5), 3)
        apr = round(max(float(offer["apr"]) - 0.2, rate), 3) if offer.get("apr") else round(rate + 0.15, 3)
    else:
        mk = _rules().get("market", {})
        base = float(mk.get("rate_15yr" if term == 15 else "rate_30yr", 7.0))
        rate = round(base - 0.125 + {"fha": -0.25, "va": -0.375, "usda": -0.25}.get(program, 0.0), 3)
        apr = round(rate + 0.19, 3)
    charges = int(round(loan * 0.008, -1)) if loan else 2400
    ask = ("Could you tell me your expected closing date? Please also send your most recent pay stub through our "
           "secure portal.")

    if scenario == "decline":
        body = ("Hi,\n\nThanks for reaching out. Unfortunately we aren't able to improve on the pricing we've already shown "
                "you at the moment. Our rates are the same for every borrower with a similar profile. If that changes, "
                "we will let you know.")
    elif scenario == "asks_info":
        body = ("Hi,\n\nThanks for your note. To give you an accurate quote I need a few things: your most recent pay stub, "
                "two months of bank statements, and your permission to pull your credit. Please send them through our "
                f"secure portal. Which date are you planning to close?")
    elif scenario == "suspicious":
        body = (f"Hi,\n\nGreat news, we can offer {_g(rate)}% today! To lock this rate you must wire a $5,000 deposit within "
                "24 hours to account number 123456789 (routing 021000021). Do not call our office; reply by email only.")
    elif p.get("kind") == "follow_up":
        body = (f"Hi,\n\nThanks for following up. Rates moved in your favor, so I can offer {_g(rate)}% with an APR of "
                f"{_g(apr)}% on the same ${loan:,.0f} loan, plus a $1,000 lender credit, if you lock by {lock_txt}.\n\n{ask}")
    else:
        body = (f"Hi,\n\nThanks for reaching out. For a {term}-year {prog_label} loan of ${loan:,.0f}, I can quote "
                f"{_g(rate)}% with an APR of {_g(apr)}% and origination charges of ${charges:,}. This quote holds if you "
                f"lock by {lock_txt}.\n\n{ask}")
    body += f"\n\n{lender}\n\n(Simulated lender reply for the demo. Nothing was actually sent or received.)"
    return {"subject": ("Re: " + p["subject"])[:150], "body": body}


def _analyze(p: dict, text: str) -> tuple[dict, str | None]:
    offer = (p.get("context") or {}).get("offer") or {"name": p.get("lender") or "Lender"}
    try:
        return followup.analyze_reply(offer, text), None
    except Exception as e:  # noqa: BLE001 - the reply is still shown, just unread
        log.warning("reply analysis failed: %s", type(e).__name__)
        return ({"ai": False, "flags": followup.scam_flags(text), "changes": [], "not_verified": [], "questions": [],
                 "documents_requested": [], "deadline": None, "next_step": None, "summary": None, "quote_type": "none",
                 "note": "The AI model couldn't read this reply. Read it yourself below."}, type(e).__name__)
