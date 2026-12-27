import logging
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.core.observability import unavailable


def test_operational_error_has_correlated_safe_response(caplog):
    logger = logging.getLogger("tests.runtime-errors")
    secret = "database-password-must-not-leak"

    try:
        raise RuntimeError(secret)
    except RuntimeError as exc:
        error = unavailable(logger, "dashboard.candidate_staging", exc)

    assert error.status_code == 503
    error_id = error.headers["X-SpeakSphere-Error-ID"]
    assert error_id not in error.detail
    assert secret not in error.detail
    assert error_id in caplog.text
    assert "dashboard.candidate_staging" in caplog.text
    assert "RuntimeError" in caplog.text
    assert secret not in caplog.text


def test_onboarding_database_failure_is_not_reported_as_success(monkeypatch):
    import app.core.security as security

    monkeypatch.setattr(security.settings, "DATABASE_BACKEND", "postgres")
    monkeypatch.setattr(security.settings, "DATABASE_URL", "postgresql://configured")
    monkeypatch.setattr(
        security.psycopg,
        "connect",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("db-secret")),
    )
    session = {
        "google_sub": "verified-sub", "auth_provider": "google",
        "user_email": "owner@example.com",
        "user_name": "Owner",
        "csrf_token": "csrf",
        "needs_onboarding": True,
    }
    request = SimpleNamespace(session=session, headers={"x-csrf-token": "csrf"})
    payload = security.OnboardRequest(
        name="Owner", phone_number="+918008731789", business_name="Asthra Labs"
    )

    with pytest.raises(HTTPException) as caught:
        security.onboard(payload, request)

    assert caught.value.status_code == 503
    assert "db-secret" not in caught.value.detail
    assert session["needs_onboarding"] is True
    assert "merchant_id" not in session


def test_onboarding_missing_postgres_url_is_not_reported_as_success(monkeypatch):
    import app.core.security as security

    monkeypatch.setattr(security.settings, "DATABASE_BACKEND", "postgres")
    monkeypatch.setattr(security.settings, "DATABASE_URL", None)
    session = {
        "google_sub": "verified-sub", "auth_provider": "google",
        "user_email": "owner@example.com",
        "csrf_token": "csrf",
        "needs_onboarding": True,
    }
    request = SimpleNamespace(session=session, headers={"x-csrf-token": "csrf"})
    payload = security.OnboardRequest(
        name="Owner", phone_number="+918008731789", business_name="Asthra Labs"
    )

    with pytest.raises(HTTPException) as caught:
        security.onboard(payload, request)

    assert caught.value.status_code == 503
    assert session["needs_onboarding"] is True
    assert "merchant_id" not in session


def test_http_operational_reference_stays_in_diagnostics(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.core.security import install_security
    from tests.auth_helpers import configure_demo
    configure_demo(monkeypatch, 'merchant')
    app = FastAPI()
    install_security(app)

    @app.get('/unavailable')
    def fail():
        raise unavailable(logging.getLogger('tests.runtime-errors'), 'test', RuntimeError('secret'))

    response = TestClient(app).get('/unavailable')
    assert response.status_code == 503
    assert response.headers['X-SpeakSphere-Error-ID'] not in response.text
    assert response.json()['detail'] == 'Processing unavailable'


def test_dashboard_transactions_passes_pagination_and_search(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import app.api.v1.dashboard_endpoints as dash
    from app.core.security import install_security, router as auth_router
    from tests.auth_helpers import configure_demo, sign_in

    configure_demo(monkeypatch, 'm1')
    captured = {}

    def fake_list_transactions(merchant_id, *, limit=25, **kwargs):
        captured.update(merchant_id=merchant_id, limit=limit, **kwargs)
        return []

    monkeypatch.setattr(dash.ledger, 'list_transactions', fake_list_transactions)
    app = FastAPI()
    install_security(app)
    app.include_router(auth_router, prefix='/api/v1')
    app.include_router(dash.router, prefix='/api/v1')
    client = TestClient(app)
    sign_in(client)

    res = client.get('/api/v1/dashboard/transactions', params={'limit': 50, 'offset': 50, 'search': 'Asha'})
    assert res.status_code == 200
    assert captured == {'merchant_id': 'm1', 'limit': 50, 'offset': 50, 'search': 'Asha'}
