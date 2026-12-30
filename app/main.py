"""FastAPI app: serves the dashboard + API. Run:  uv run python -m app.main"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import re
import secrets
import threading
import time
from urllib.parse import urlencode
from pathlib import Path

import pymupdf
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app import embed, llm, pipeline, report, risk_model, score
from app.mortgage.api import router as mortgage_router
from app.property import pipeline as prop
from app.vision import IMG_EXT
from config import APP_PASSPHRASE, HOST, MODEL_DIR, PACKAGES_DIR, PORT, WEB_DIR

app = FastAPI(title="Building Health Score", docs_url=None, redoc_url=None)

ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,59}$")
SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")
MAX_UPLOAD = 25 * 1024 * 1024
_SECRET = secrets.token_bytes(32)          # new each server start
_TOKEN = hmac.new(_SECRET, APP_PASSPHRASE.encode(), hashlib.sha256).hexdigest()
_busy = threading.Lock()                   # one analysis at a time (single GPU)


# ---------------- auth (shared passphrase for the LAN demo) ----------------
OPEN_PATHS = ("/api/login", "/api/status")


@app.middleware("http")
async def gate(request: Request, call_next):
    p = request.url.path
    if APP_PASSPHRASE and p.startswith("/api/") and not p.startswith(OPEN_PATHS):
        if not hmac.compare_digest(request.cookies.get("bhs", ""), _TOKEN):
            # An embed session (signed partner link) may use the API, but not upload documents.
            embedded = embed.check_session(request.cookies.get(embed.COOKIE, "")) and not (p == "/api/buildings" and request.method != "GET")
            if not embedded:
                return JSONResponse({"detail": "unauthorized"}, status_code=401)
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    if p == "/embed" and embed.enabled():
        resp.headers["Content-Security-Policy"] = embed.frame_ancestors()   # only the listed host sites may frame this page
    else:
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Content-Security-Policy"] = "frame-ancestors 'none'"
    resp.headers["Referrer-Policy"] = "no-referrer"
    if not p.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-cache"  # always revalidate UI files (avoids stale JS after updates)
    return resp


class Login(BaseModel):
    passphrase: str


@app.post("/api/login")
def login(body: Login):
    time.sleep(0.3)  # slow brute force a little
    if APP_PASSPHRASE and not hmac.compare_digest(body.passphrase.encode(), APP_PASSPHRASE.encode()):
        raise HTTPException(401, "wrong passphrase")
    r = JSONResponse({"ok": True})
    r.set_cookie("bhs", _TOKEN, httponly=True, samesite="strict", max_age=12 * 3600)
    return r


# ---------------- helpers ----------------
def _bid(bid: str) -> str:
    if not ID_RE.match(bid):
        raise HTTPException(400, "bad id")
    if not pipeline.package_dir(bid).is_dir():
        raise HTTPException(404, "unknown building")
    return bid


def _result(bid: str) -> dict:
    p = pipeline.result_path(bid)
    if not p.exists():
        raise HTTPException(404, "not analyzed yet")
    return json.loads(p.read_text())


# ---------------- API ----------------
@app.get("/api/status")
def status():
    s = llm.available()
    # "ollama" is kept as the key name because the frontend reads it; it means "AI backend online".
    return {"ollama": s["ok"], "backend": llm.LLM_BACKEND, "models": s["models"], "auth_required": bool(APP_PASSPHRASE),
            "mode": "live" if s["ok"] else "demo (cached results)"}


@app.get("/api/buildings")
def buildings():
    out = []
    for d in sorted(PACKAGES_DIR.iterdir()):
        if not d.is_dir():
            continue
        meta = pipeline.load_meta(d.name)
        item = {"id": d.name, "short": meta["short"], "name": meta["name"], "address": meta.get("address", ""),
                "state": meta.get("state"), "documents": len(list(d.glob("*.pdf"))),
                "photos": len([p for p in (d / "photos").glob("*") if p.suffix.lower() in IMG_EXT]) if (d / "photos").exists() else 0,
                "analyzed": False}
        rp = pipeline.result_path(d.name)
        if rp.exists():
            r = json.loads(rp.read_text())
            item.update(analyzed=True, score=r["score"]["overall"], band=r["score"]["band"],
                        sa_probability=r["special_assessment"]["probability"], fannie=r["fannie"]["summary"],
                        flags=sum(1 for f in r["red_flags"] if f["verified"] and f["severity"] == "high"),
                        analyzed_at=r["analyzed_at"])
        out.append(item)
    return out


@app.get("/api/buildings/{bid}")
def building(bid: str):
    return _result(_bid(bid))


def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj)}\n\n"


@app.get("/api/buildings/{bid}/analyze")
async def analyze(bid: str, replay: bool = False):
    bid = _bid(bid)
    live = llm.available()["ok"] and not replay

    async def stream():
        if not live:
            # Demo mode: replay cached analysis so the presentation never breaks.
            r = _result(bid)
            v = r["verification"]
            steps = [("read", f"Reading {len(r['documents'])} documents")]
            steps += [("extract", f"{d['doc']}: {d['facts']} facts, {d['verified']} citation-verified") for d in r["documents"]]
            steps += [("verify", f"Citations verified: {v['facts_verified']}/{v['facts_total']} facts, {v['flags_verified']}/{v['flags_total']} red flags"),
                      ("vision", f"Inspected {len(r['vision']['photos'])} photos" if r.get("vision") else "No photos supplied"),
                      ("forecast", f"Special assessment probability (3 yrs): {r['special_assessment']['probability']:.0%}"),
                      ("score", f"Building Health Score: {r['score']['overall']} ({r['score']['band']})"),
                      ("summary", "Executive summary ready")]
            for s, m in steps:
                yield _sse({"step": s, "status": "done", "message": m, "demo": True})
                await asyncio.sleep(0.45)
            yield _sse({"step": "complete", "status": "done", "message": "Loaded cached analysis (demo mode)", "result_id": bid, "demo": True})
            return
        if not _busy.acquire(blocking=False):
            yield _sse({"step": "error", "status": "error", "message": "Another analysis is running - please wait."})
            return
        q: asyncio.Queue = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def worker():
            try:
                for e in pipeline.run(bid):
                    loop.call_soon_threadsafe(q.put_nowait, e)
            except Exception as e:  # noqa: BLE001
                loop.call_soon_threadsafe(q.put_nowait, {"step": "error", "status": "error", "message": str(e)})
            finally:
                _busy.release()
                loop.call_soon_threadsafe(q.put_nowait, None)

        threading.Thread(target=worker, daemon=True).start()
        while True:
            e = await q.get()
            if e is None:
                break
            yield _sse(e)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.post("/api/buildings")
async def upload(name: str = Form(...), address: str = Form(""), state: str = Form(""),
                 coastal: bool = Form(False), files: list[UploadFile] = File(...),
                 photos: list[UploadFile] | None = File(None)):
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:50] or "building"
    bid, n = slug, 2
    while (PACKAGES_DIR / bid).exists():
        bid, n = f"{slug}-{n}", n + 1
    d = PACKAGES_DIR / bid
    (d / "photos").mkdir(parents=True)
    saved = 0
    for f in files:
        data = await f.read()
        if len(data) > MAX_UPLOAD or not data.startswith(b"%PDF"):
            continue  # only real PDFs under the size cap
        (d / SAFE_NAME.sub("_", Path(f.filename or "doc.pdf").name)[:80]).write_bytes(data)
        saved += 1
    for p in photos or []:
        data = await p.read()
        ext = Path(p.filename or "").suffix.lower()
        if ext in IMG_EXT and len(data) <= MAX_UPLOAD:
            (d / "photos" / SAFE_NAME.sub("_", Path(p.filename).name)[:80]).write_bytes(data)
    if not saved:
        raise HTTPException(400, "no valid PDF documents uploaded")
    meta = {"id": bid, "short": name[:60], "name": name[:120], "address": address[:200], "state": state[:2].upper(),
            "coastal": coastal, "climate": {"flood": 40, "wind": 40, "wildfire": 20, "heat": 40},
            "climate_source": "Default climate profile (no geocoded data for uploaded building in PoC)."}
    (d / "building.json").write_text(json.dumps(meta, indent=2))
    return {"id": bid, "documents": saved}


@app.get("/api/buildings/{bid}/page")
def page_image(bid: str, doc: str, page: int, q: str = ""):
    """Render the cited PDF page as PNG with the quoted text highlighted."""
    bid = _bid(bid)
    pdfs = {p.name: p for p in pipeline.package_dir(bid).glob("*.pdf")}
    if doc not in pdfs:
        raise HTTPException(404, "doc not found")
    with pymupdf.open(pdfs[doc]) as pdf:
        if not 1 <= page <= pdf.page_count:
            raise HTTPException(404, "page out of range")
        pg = pdf[page - 1]
        if q:
            hits = pg.search_for(q[:200]) or pg.search_for(q[:60])
            for rect in hits:
                pg.add_highlight_annot(rect).set_colors(stroke=(1, 0.85, 0.2))
        png = pg.get_pixmap(dpi=110).tobytes("png")
    return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})


@app.get("/api/buildings/{bid}/photo/{name}")
def photo(bid: str, name: str):
    bid = _bid(bid)
    d = pipeline.package_dir(bid) / "photos"
    p = d / Path(name).name
    if not p.exists() or p.suffix.lower() not in IMG_EXT:
        raise HTTPException(404)
    return FileResponse(p)


class Ask(BaseModel):
    question: str


@app.post("/api/buildings/{bid}/ask")
def ask(bid: str, body: Ask):
    bid = _bid(bid)
    ip = pipeline.index_path(bid)
    if not ip.exists():
        raise HTTPException(404, "documents not indexed - run analysis first")
    if not llm.available()["ok"]:
        raise HTTPException(503, "AI model offline (demo mode)")
    index = json.loads(ip.read_text())
    if report.refresh_index(index):   # embedding model changed since analysis: re-embed once and save
        ip.write_text(json.dumps(index))
    return report.ask(index, body.question[:500])


class WhatIf(BaseModel):
    overrides: dict[str, float]


@app.post("/api/buildings/{bid}/whatif")
def whatif(bid: str, body: WhatIf):
    r = _result(_bid(bid))
    f = dict(r["features"])
    for k, v in body.overrides.items():
        if k in f:
            f[k] = float(v)
    sa = risk_model.predict(f)
    disc = bool((r["facts"].get("special_assessment_discussed") or {}).get("value"))
    return {"special_assessment": sa, "score": score.compute(f, sa["probability"], disc), "features": f}


# ---------------- Property Intelligence (buyers & realtors) ----------------
class Lookup(BaseModel):
    address: str


def _pid(pid: str) -> str:
    if not ID_RE.match(pid) or not prop.meta_path(pid).exists():
        raise HTTPException(404, "unknown property")
    return pid


@app.post("/api/property/lookup")
def property_lookup(body: Lookup):
    addr = body.address.strip()
    if not 5 <= len(addr) <= 200:
        raise HTTPException(400, "enter a full street address")
    m = prop.lookup(addr)
    if not m:
        raise HTTPException(404, "Address not found. Try the format: 123 Main St, City, ST 12345")
    m["cached"] = prop.result_path(m["id"]).exists()
    return m


@app.get("/api/property/meta")
def property_meta():
    """Distance-tier thresholds the scores use, so the UI colors map markers consistently."""
    from app.property import scoring as ps
    return {"tiers": {c: {"walk_km": w, "drive_km": d, "label": l} for c, (_, w, d, l) in ps.CONV.items()},
            "school_tiers": {"walk_km": 1.5, "drive_km": 8.0}, "transit_walk_km": 0.4,
            "sections": ps.SECTIONS, "default_weights": ps.DEFAULT_WEIGHTS}


@app.get("/api/property")
def property_recent():
    return prop.recent()


@app.get("/api/property/{pid}")
def property_result(pid: str):
    pid = _pid(pid)
    if not prop.result_path(pid).exists():
        raise HTTPException(404, "not analyzed yet")
    return prop.load(pid)


@app.get("/api/property/{pid}/analyze")
async def property_analyze(pid: str, replay: bool = False):
    pid = _pid(pid)
    cached = prop.result_path(pid).exists()

    async def stream():
        if replay and cached:
            r = json.loads(prop.result_path(pid).read_text(encoding="utf-8"))
            for k, s in r["sources"].items():
                yield _sse({"step": k, "status": "done" if s["status"] == "ok" else "warn",
                            "message": f"{k}: {s['source']} (cached {s['retrieved_at'][:10]})", "demo": True})
                await asyncio.sleep(0.3)
            yield _sse({"step": "complete", "status": "done", "message": "Loaded cached report", "result_id": pid, "demo": True})
            return
        q: asyncio.Queue = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def worker():
            try:
                for e in prop.run(pid):
                    loop.call_soon_threadsafe(q.put_nowait, e)
            except Exception as e:  # noqa: BLE001
                loop.call_soon_threadsafe(q.put_nowait, {"step": "error", "status": "error", "message": str(e)[:300]})
            finally:
                loop.call_soon_threadsafe(q.put_nowait, None)

        threading.Thread(target=worker, daemon=True).start()
        while True:
            e = await q.get()
            if e is None:
                break
            if e["step"] == "complete":
                e["result_id"] = pid
            yield _sse(e)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


# ---------------- Home financing (pre-approval calculator, lenders, assistant) ----------------
app.include_router(mortgage_router)


@app.get("/api/model-card")
def model_card():
    p = MODEL_DIR / "model_card.json"
    if not p.exists():
        raise HTTPException(404, "train the model first")
    return json.loads(p.read_text())


_DIST = WEB_DIR.parent / "web_dist"  # React build (frontend/); falls back to the legacy vanilla UI
@app.get("/embed")
def embed_page(request: Request, token: str = ""):
    """The embeddable app. A valid signed link sets an embed session cookie, then redirects to a clean URL."""
    index = _DIST / "index.html"
    if not embed.enabled() or not index.exists():
        raise HTTPException(404)
    if token:
        partner = embed.check_token(token)
        if not partner:
            return PlainTextResponse("This embed link is invalid or has expired.", status_code=403)
        rest = "&".join(f"{k}={v}" for k, v in request.query_params.items() if k != "token")
        r = RedirectResponse("/embed" + (f"?{rest}" if rest else ""), status_code=303)
        r.set_cookie(embed.COOKIE, embed.session_value(partner), httponly=True, secure=True, samesite="none", max_age=embed.SESSION_S)
        return r
    if not embed.check_session(request.cookies.get(embed.COOKIE, "")):
        return PlainTextResponse("This page needs a signed embed link.", status_code=403)
    return FileResponse(index, media_type="text/html")
app.mount("/", StaticFiles(directory=_DIST if (_DIST / "index.html").exists() else WEB_DIR, html=True), name="web")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host=HOST, port=PORT, log_level="info")
