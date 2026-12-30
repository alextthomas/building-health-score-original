"""/api/mortgage/mail/* routes: the demo outbox. Behind the same passphrase gate as the rest of /api.

The assistant can only create drafts (see agent.propose_email). The only way an email leaves "proposed" is the
confirm route below, which the browser calls when the user presses Send, with the hash of what they were looking at.
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Path, Query
from pydantic import BaseModel, ConfigDict, Field

from app.mortgage import mailbox

router = APIRouter(prefix="/api/mortgage/mail")
THREAD = r"^[a-z0-9]{8,40}$"
PID = Path(pattern=r"^p_[a-f0-9]{12}$")
RID = Path(pattern=r"^r_[a-f0-9]{12}$")


def _run(fn, *args, **kw):
    try:
        return fn(*args, **kw)
    except mailbox.MailError as e:
        raise HTTPException(e.code, e.message)


class ThreadIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    thread: str = Field(pattern=THREAD)


class EditIn(ThreadIn):
    to: str | None = Field(None, max_length=254)
    subject: str | None = Field(None, max_length=150)
    body: str | None = Field(None, max_length=4000)


class ConfirmIn(ThreadIn):
    content_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    demo_scenario: Literal["friendly", "decline", "asks_info", "suspicious"] = "friendly"


@router.get("/status")
def mail_status():
    return mailbox.status()


@router.get("/proposals")
def proposals(thread: str = Query(pattern=THREAD)):
    return _run(mailbox.list_proposals, thread)


@router.delete("/proposals")
def delete_proposals(thread: str = Query(pattern=THREAD)):
    """Remove this browser's whole outbox (drafts, sent copies and replies)."""
    return {"deleted": _run(mailbox.delete_thread, thread)}


@router.post("/proposals/{pid}/edit")
def edit(body: EditIn, pid: str = PID):
    return _run(mailbox.edit, body.thread, pid, to=body.to, subject=body.subject, body=body.body)


@router.post("/proposals/{pid}/confirm")
def confirm(body: ConfirmIn, pid: str = PID):
    return _run(mailbox.confirm, body.thread, pid, body.content_hash, body.demo_scenario)


@router.post("/proposals/{pid}/cancel")
def cancel(body: ThreadIn, pid: str = PID):
    return _run(mailbox.cancel, body.thread, pid)


@router.post("/proposals/{pid}/replies/{rid}/applied")
def applied(body: ThreadIn, pid: str = PID, rid: str = RID):
    return _run(mailbox.mark_applied, body.thread, pid, rid)
