from fastapi.testclient import TestClient

from app.main import app
from config import APP_PASSPHRASE

c = TestClient(app)


def login():
    r = c.post("/api/login", json={"passphrase": APP_PASSPHRASE})
    assert r.status_code == 200


def test_api_requires_auth():
    fresh = TestClient(app)
    assert fresh.get("/api/buildings").status_code == 401
    assert fresh.post("/api/login", json={"passphrase": "wrong"}).status_code == 401


def test_status_open():
    assert "ollama" in TestClient(app).get("/api/status").json()


def test_buildings_and_model_card():
    login()
    ids = {b["id"] for b in c.get("/api/buildings").json()}
    assert {"bayview-towers", "maple-commons", "sierra-ridge", "harbor-point-lofts"} <= ids
    assert c.get("/api/model-card").json()["metrics"]["auc"] > 0.8


def test_page_render_and_path_safety():
    login()
    r = c.get("/api/buildings/bayview-towers/page", params={"doc": "02_reserve_study.pdf", "page": 1, "q": "percent funded of 31%"})
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert c.get("/api/buildings/bayview-towers/page", params={"doc": "../../config.py", "page": 1}).status_code == 404
    assert c.get("/api/buildings/..%2F..%2Fapp/page", params={"doc": "x", "page": 1}).status_code in (400, 404)


def test_demo_mode_replay_streams_to_completion():
    login()
    with c.stream("GET", "/api/buildings/maple-commons/analyze", params={"replay": True}) as r:
        body = "".join(r.iter_text())
    assert '"step": "complete"' in body and '"demo": true' in body


def test_upload_rejects_non_pdf():
    login()
    r = c.post("/api/buildings", data={"name": "Evil Test Assoc"}, files=[("files", ("x.pdf", b"not a pdf", "application/pdf"))])
    assert r.status_code == 400
    import shutil
    from config import PACKAGES_DIR
    for d in PACKAGES_DIR.glob("evil-test-assoc*"):
        shutil.rmtree(d)
