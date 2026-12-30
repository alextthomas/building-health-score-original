import importlib

import pytest
from fastapi.testclient import TestClient

SECRET = "x" * 32
HOST = "https://partner.example.com"


@pytest.fixture()
def client(monkeypatch, tmp_path):
    import config
    monkeypatch.setattr(config, "EMBED_SECRET", SECRET)
    monkeypatch.setattr(config, "EMBED_ORIGINS", [HOST])
    from app import embed, main
    importlib.reload(embed)
    monkeypatch.setattr(main, "embed", embed)
    (tmp_path / "index.html").write_text("<html>ok</html>")
    monkeypatch.setattr(main, "_DIST", tmp_path)
    return TestClient(main.app, base_url="https://testserver"), embed


def test_token_roundtrip_and_tamper(client):
    _, embed = client
    t = embed.issue_token("acme")
    assert embed.check_token(t) == "acme"
    assert embed.check_token(t[:-1] + ("0" if t[-1] != "0" else "1")) is None
    assert embed.check_token("evil." + t.split(".", 1)[1]) is None
    assert embed.check_token(embed.issue_token("acme", days=-1)) is None   # expired


def test_bad_partner_name(client):
    _, embed = client
    with pytest.raises(ValueError):
        embed.issue_token("Bad Name!")


def test_embed_needs_token(client):
    c, _ = client
    assert c.get("/embed").status_code == 403
    assert c.get("/embed?token=junk").status_code == 403


def test_valid_link_sets_cookie_and_allows_only_listed_host(client):
    c, embed = client
    r = c.get(f"/embed?token={embed.issue_token('acme')}&view=property", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/embed?view=property"   # token stripped from the URL
    assert "bhs_embed=" in r.headers["set-cookie"] and "SameSite=none" in r.headers["set-cookie"]
    r = c.get("/embed?view=property")
    assert r.status_code == 200
    assert r.headers["content-security-policy"] == f"frame-ancestors {HOST}"
    assert "x-frame-options" not in r.headers


def test_other_pages_cannot_be_framed(client):
    c, _ = client
    r = c.get("/api/status")
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["content-security-policy"] == "frame-ancestors 'none'"


def test_embed_session_reaches_api_but_cannot_upload(client):
    c, embed = client
    assert c.get("/api/buildings").status_code == 401
    c.get(f"/embed?token={embed.issue_token('acme')}")
    assert c.get("/api/buildings").status_code == 200
    assert c.post("/api/buildings", data={"name": "x"}).status_code == 401


def test_disabled_without_config(monkeypatch):
    import config
    monkeypatch.setattr(config, "EMBED_SECRET", "")
    monkeypatch.setattr(config, "EMBED_ORIGINS", [])
    from app import embed, main
    importlib.reload(embed)
    monkeypatch.setattr(main, "embed", embed)
    assert TestClient(main.app).get("/embed").status_code == 404
