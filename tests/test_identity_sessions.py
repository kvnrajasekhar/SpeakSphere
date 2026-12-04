"""Identity contracts without live Google calls or a privileged database."""
from unittest.mock import ANY, MagicMock
from uuid import uuid4

import pytest
from fastapi import Depends, FastAPI, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.core import security
from config import settings
from tests.auth_helpers import configure_demo, sign_in


@pytest.fixture
def auth(monkeypatch):
    configure_demo(monkeypatch, str(uuid4()))
    monkeypatch.setattr(settings, 'GOOGLE_CLIENT_ID', 'test-client')
    claims = {'sub': 'stable-sub', 'email': 'owner@example.com', 'email_verified': True, 'name': 'Owner'}
    verifier = MagicMock(side_effect=lambda *args: dict(claims))
    monkeypatch.setattr(security.id_token, 'verify_oauth2_token', verifier)
    conn = MagicMock()
    conn.__enter__.return_value = conn
    conn.execute.return_value.fetchone.return_value = None
    monkeypatch.setattr(security, '_account_connection', lambda: conn)
    app = FastAPI()
    security.install_security(app)
    app.include_router(security.router, prefix='/api/v1')

    @app.get('/protected')
    def protected(identity=Depends(security.dashboard_identity)):
        return {'merchant_id': identity.merchant_id}

    @app.websocket('/ws')
    async def websocket(ws: WebSocket, identity=Depends(security.dashboard_websocket_identity)):
        await ws.accept()
        await ws.send_json({'merchant_id': identity.merchant_id})
        await ws.close()

    return TestClient(app), claims, conn, verifier


def google_login(client):
    response = client.post('/api/v1/auth/google', json={'credential': 'verified-token'})
    assert response.status_code == 200, response.text
    client.headers['X-CSRF-Token'] = response.json()['csrf_token']
    return response.json()


def merchant():
    return {'id': uuid4(), 'business_name': 'Shop', 'phone_e164': None,
            'preferred_language': 'te', 'script_preference': 'Telugu'}


def test_subject_login_preserves_id_after_email_change(auth):
    client, claims, conn, verifier = auth
    row = merchant()
    conn.execute.return_value.fetchone.return_value = row
    first = google_login(client)
    claims['email'] = 'renamed@example.com'
    second = google_login(client)
    assert first['merchant_id'] == second['merchant_id'] == str(row['id'])
    assert second['email'] == claims['email']
    assert second['preferred_language'] == 'te' and second['phone_number'] == ''
    assert first['csrf_token'] != second['csrf_token']
    queries = [str(call.args[0]) for call in conn.execute.call_args_list]
    assert any('WHERE google_sub=' in q for q in queries)
    assert not any('WHERE owner_email' in q or 'WHERE phone_e164' in q for q in queries)
    verifier.assert_called_with('verified-token', ANY, 'test-client')


@pytest.mark.parametrize('bad_claim', [{'sub': ''}, {'sub': None}, {'email_verified': False}, {'email': None}, {'name': {}}, {'picture': []}])
def test_invalid_google_claims_rejected(auth, bad_claim):
    client, claims, conn, _ = auth
    claims.update(bad_claim)
    assert client.post('/api/v1/auth/google', json={'credential': 'token'}).status_code == 401
    conn.execute.assert_not_called()


def test_google_requires_config_and_has_no_test_token_bypass(auth, monkeypatch):
    client, _, _, verifier = auth
    verifier.side_effect = ValueError('bad token')
    assert client.post('/api/v1/auth/google', json={'credential': 'test:owner@example.com'}).status_code == 401
    monkeypatch.setattr(settings, 'GOOGLE_CLIENT_ID', None)
    assert client.post('/api/v1/auth/google', json={'credential': 'token'}).status_code == 503


def test_phone_free_onboarding_preferences_and_incomplete_logout(auth):
    client, _, conn, _ = auth
    session = google_login(client)
    assert session['needs_onboarding'] and client.get('/protected').status_code == 401
    assert client.post('/api/v1/auth/onboard', json={'name': 'Owner', 'business_name': 'Shop'}, headers={'X-CSRF-Token': 'wrong'}).status_code == 403
    response = client.post('/api/v1/auth/onboard', json={'name': 'Owner', 'business_name': 'Shop',
        'preferred_language': 'te', 'script_preference': 'Telugu'})
    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved['merchant_id'] and saved['phone_number'] == '' and not saved['needs_onboarding']
    assert saved['preferred_language'] == 'te' and client.get('/protected').status_code == 200
    insert = next(c for c in conn.execute.call_args_list if 'INSERT INTO merchants' in c.args[0])
    assert insert.args[1][1] == 'stable-sub' and insert.args[1][5] is None
    google_login(client)
    assert client.post('/api/v1/auth/logout').status_code == 200
    assert client.get('/api/v1/auth/session').status_code == 401


def test_existing_onboarding_uses_subject_id_and_preserves_tax_data(auth):
    client, _, conn, _ = auth
    row = merchant()
    conn.execute.return_value.fetchone.return_value = row
    google_login(client)
    response = client.post('/api/v1/auth/onboard', json={'name': 'Updated', 'business_name': 'Updated Shop', 'phone_number': '9876543210'})
    assert response.status_code == 200
    assert response.json()['merchant_id'] == str(row['id'])
    update = next(c for c in conn.execute.call_args_list if 'SET owner_name=' in c.args[0])
    assert update.args[1][2] == '+919876543210'
    assert 'tax_address' not in update.args[0]


def test_development_settings_csrf_and_production_denial(auth, monkeypatch):
    client, _, _, _ = auth
    sign_in(client)
    assert client.post('/api/v1/auth/settings', json={'preferred_language': 'hi', 'script_preference': 'Devanagari'}, headers={'X-CSRF-Token': 'wrong'}).status_code == 403
    assert client.post('/api/v1/auth/settings', json={'preferred_language': 'hi', 'script_preference': 'Devanagari'}).status_code == 200
    assert client.get('/api/v1/auth/session').json()['preferred_language'] == 'hi'
    assert client.get('/api/v1/auth/settings').json()['script_preference'] == 'Devanagari'
    monkeypatch.setattr(settings, 'ENVIRONMENT', 'production')
    assert not client.get('/api/v1/auth/config').json()['development_login_enabled']
    assert client.post('/api/v1/auth/login', json={'username': 'demo', 'password': 'anything'}).status_code == 403
    assert client.get('/protected').status_code == 401


def test_google_settings_persist_under_tenant_scope(auth):
    client, _, conn, _ = auth
    row = merchant()
    conn.execute.return_value.fetchone.return_value = row
    google_login(client)
    response = client.post('/api/v1/auth/settings', json={'preferred_language': 'hi', 'script_preference': 'Devanagari'})
    assert response.status_code == 200
    update = next(c for c in conn.execute.call_args_list if 'UPDATE merchants SET preferred_language' in c.args[0])
    assert update.args[1] == ('hi', 'Devanagari', str(row['id']))
    assert any(c.args[1] == (str(row['id']),) and 'app.merchant_id' in c.args[0] for c in conn.execute.call_args_list)


def test_websocket_cookie_origin_and_tenant_checks(auth):
    client, _, _, _ = auth
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect('/ws', headers={'Origin': 'http://testserver'}): pass
    sign_in(client)
    for headers, url in [({}, '/ws'), ({'Origin': 'https://evil.invalid'}, '/ws'), ({'Origin': 'http://testserver'}, '/ws?merchant_id=other')]:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(url, headers=headers): pass
    with client.websocket_connect('/ws', headers={'Origin': 'http://testserver'}) as ws:
        assert ws.receive_json()['merchant_id'] == settings.DASHBOARD_DEMO_MERCHANT_ID


def test_claimed_identity_cannot_onboard_or_save_settings_without_session(auth):
    client, _, _, _ = auth
    assert client.post('/api/v1/auth/onboard', json={'name': 'Owner', 'business_name': 'Shop'}).status_code == 401
    assert client.post('/api/v1/auth/settings', json={}).status_code == 401


def test_persistent_cookie_and_production_secret(auth, monkeypatch):
    client, _, _, _ = auth
    response = client.post('/api/v1/auth/google', json={'credential': 'verified-token'})
    cookie = response.headers['set-cookie'].lower()
    assert 'max-age=2592000' in cookie and 'httponly' in cookie and 'samesite=lax' in cookie
    monkeypatch.setattr(settings, 'ENVIRONMENT', 'production')
    monkeypatch.setattr(settings, 'DASHBOARD_SESSION_SECRET', '')
    with pytest.raises(ValueError, match='stable DASHBOARD_SESSION_SECRET'):
        security.install_security(FastAPI())


def test_application_entry_starts_dashboard():
    from app.main import create_app
    client = TestClient(create_app())
    response = client.get('/', follow_redirects=False)
    assert response.status_code == 307 and response.headers['location'] == '/dashboard/'

# Guided, one-answer-at-a-time onboarding

def start_journey(client, language='te'):
    response = client.get('/api/v1/auth/onboarding')
    assert response.status_code == 200
    client.headers['X-CSRF-Token'] = response.json()['csrf_token']
    return answer(client, 'language', language)


def answer(client, step, value):
    return client.post('/api/v1/auth/onboarding', json={'step': step, 'value': value})


def test_guided_language_first_and_one_answer_per_request(auth):
    client, _, conn, _ = auth
    response = client.get('/api/v1/auth/onboarding')
    assert response.json()['step'] == 'language'
    token = response.json()['csrf_token']
    assert answer(client, 'language', 'te').status_code == 403
    client.headers['X-CSRF-Token'] = token
    assert answer(client, 'name', 'Owner').status_code == 409
    response = answer(client, 'language', 'te')
    assert response.json()['step'] == 'sign_in'
    assert response.json()['script_preference'] == 'Telugu'
    assert client.get('/api/v1/auth/onboarding').json()['preferred_language'] == 'te'
    conn.execute.assert_not_called()
    assert client.post('/api/v1/auth/onboarding', json={'step': 'language', 'value': 'te', 'name': 'Extra'}).status_code == 422
    assert answer(client, 'language', 'unsupported').status_code == 422


def test_guided_steps_resume_and_commit_only_at_phone(auth):
    client, _, conn, _ = auth
    start_journey(client)
    logged_in = google_login(client)
    assert logged_in['preferred_language'] == 'te' and logged_in['script_preference'] == 'Telugu'
    assert client.get('/api/v1/auth/onboarding').json()['step'] == 'name'
    assert answer(client, 'business_name', 'Too soon').status_code == 409
    assert answer(client, 'name', '   ').status_code == 422
    assert answer(client, 'name', 'Owner').json()['step'] == 'business_name'
    restored = client.get('/api/v1/auth/onboarding').json()
    assert restored['name'] == 'Owner' and restored['step'] == 'business_name'
    assert answer(client, 'phone_number', '').status_code == 409
    assert answer(client, 'business_name', 'Our Shop').json()['step'] == 'phone_number'
    assert not any('INSERT INTO merchants' in c.args[0] for c in conn.execute.call_args_list)
    assert client.get('/protected').status_code == 401
    assert answer(client, 'phone_number', 'bad').status_code == 422
    assert client.get('/api/v1/auth/onboarding').json()['step'] == 'phone_number'
    final = answer(client, 'phone_number', '').json()
    assert final['step'] == 'complete' and final['session']['phone_number'] == ''
    assert final['session']['name'] == 'Owner' and final['session']['business_name'] == 'Our Shop'
    assert final['session']['preferred_language'] == 'te'
    writes = len(conn.execute.call_args_list)
    assert answer(client, 'phone_number', '').json()['session']['merchant_id'] == final['session']['merchant_id']
    assert len(conn.execute.call_args_list) == writes
    assert client.get('/protected').status_code == 200
    assert answer(client, 'name', 'Unexpected edit').status_code == 409


def test_guided_draft_is_not_carried_to_another_google_owner(auth):
    client, claims, _, _ = auth
    start_journey(client, 'hi')
    google_login(client)
    answer(client, 'name', 'First owner')
    google_login(client)
    assert client.get('/api/v1/auth/onboarding').json()['name'] == 'First owner'
    claims['sub'] = 'another-owner'
    google_login(client)
    progress = client.get('/api/v1/auth/onboarding').json()
    assert progress['step'] == 'name' and progress['name'] == ''
    assert progress['preferred_language'] == 'hi'


def test_guided_phone_failure_retains_current_step(auth, monkeypatch):
    client, _, _, _ = auth
    start_journey(client)
    google_login(client)
    answer(client, 'name', 'Owner')
    answer(client, 'business_name', 'Shop')
    def fail():
        raise security.HTTPException(503, 'Merchant setup unavailable')
    monkeypatch.setattr(security, '_account_connection', fail)
    response = answer(client, 'phone_number', '9876543210')
    assert response.status_code == 503
    progress = client.get('/api/v1/auth/onboarding').json()
    assert progress['step'] == 'phone_number' and progress['name'] == 'Owner'
    assert client.get('/protected').status_code == 401


def test_guided_origin_and_development_preferences(auth):
    client, _, _, _ = auth
    start_journey(client, 'ta')
    assert client.post('/api/v1/auth/onboarding', json={'step': 'language', 'value': 'en'}, headers={'Origin': 'https://evil.invalid'}).status_code == 403
    signed_in = sign_in(client).json()
    assert signed_in['preferred_language'] == 'ta' and signed_in['script_preference'] == 'Tamil'
