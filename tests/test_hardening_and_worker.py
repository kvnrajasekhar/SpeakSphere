"""Unit tests for Steps 3-5: invoice worker APIs, session revocation, error envelope, and migrations."""
from pathlib import Path
from fastapi.testclient import TestClient

from app.main import app
from app.core import security
from config import settings
from scripts.apply_migrations import apply_migrations


def test_unified_error_envelope_on_unauthorized():
    client = TestClient(app)
    res = client.get("/api/v1/workflow/recovery")
    assert res.status_code == 401
    body = res.json()
    assert body["detail"] == "Authentication required"
    assert body["error"]["code"] == "UNAUTHORIZED"
    assert body["error"]["message"] == "Authentication required"


def test_session_revocation_on_logout(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    monkeypatch.setattr(settings, "DASHBOARD_DEMO_PASSWORD", "test-pass-123")
    monkeypatch.setattr(settings, "DASHBOARD_DEMO_USERNAME", "demo")
    monkeypatch.setattr(settings, "DATABASE_BACKEND", "firestore")
    security.REVOKED_SESSIONS.clear()

    client = TestClient(app)
    login_res = client.post(
        "/api/v1/auth/login",
        json={"username": "demo", "password": "test-pass-123"},
    )
    assert login_res.status_code == 200
    csrf = login_res.json()["csrf_token"]
    saved_cookie = client.cookies.get("speaksphere_session")
    assert saved_cookie

    logout_res = client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": csrf})
    assert logout_res.status_code == 200

    # Replaying a copied session cookie after logout must be rejected.
    replay_client = TestClient(app)
    replay_client.cookies.set("speaksphere_session", saved_cookie)
    res = replay_client.get("/api/v1/workflow/recovery")
    assert res.status_code == 401
    assert "revoked" in res.json()["detail"].lower()


def test_ready_endpoint_when_firestore_backend(monkeypatch):
    monkeypatch.setattr(settings, "DATABASE_BACKEND", "firestore")
    client = TestClient(app)
    res = client.get("/ready")
    assert res.status_code == 200
    assert res.json()["status"] == "ready"


def test_apply_migrations_requires_database_url(tmp_path: Path):
    try:
        apply_migrations("", tmp_path)
        assert False, "Expected ValueError"
    except ValueError as exc:
        assert "DATABASE_URL" in str(exc)
