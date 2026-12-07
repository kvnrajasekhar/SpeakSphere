"""Opt-in PostgreSQL checks. Use a disposable DB and a non-owner, non-BYPASSRLS role.

IDENTITY_TEST_DATABASE_URL=... python -m pytest tests/test_identity_postgres.py -q
"""
import os
from uuid import uuid4

import psycopg
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import security
from app.schemas.transaction import TransactionCandidate
from app.services import postgres_ledger as ledger
from app.services.postgres_db import PostgresDatabase
from config import settings
from tests.auth_helpers import configure_demo


@pytest.fixture
def account(monkeypatch):
    dsn = os.getenv('IDENTITY_TEST_DATABASE_URL')
    if not dsn:
        pytest.skip('Set IDENTITY_TEST_DATABASE_URL to an isolated test database')
    configure_demo(monkeypatch, str(uuid4()))
    monkeypatch.setattr(settings, 'DATABASE_BACKEND', 'postgres')
    monkeypatch.setattr(settings, 'DATABASE_URL', dsn)
    monkeypatch.setattr(settings, 'GOOGLE_CLIENT_ID', 'test-client')
    db = PostgresDatabase(dsn)
    with psycopg.connect(dsn) as conn:
        role = conn.execute('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()
        assert role == (False, False), 'Identity checks must exercise RLS'
    claims = {'sub': str(uuid4()), 'email': 'owner@example.com', 'email_verified': True}
    monkeypatch.setattr(security.id_token, 'verify_oauth2_token', lambda *args: dict(claims))
    app = FastAPI()
    security.install_security(app)
    app.include_router(security.router, prefix='/api/v1')
    client = TestClient(app)
    response = client.get('/api/v1/auth/onboarding')
    client.headers['X-CSRF-Token'] = response.json()['csrf_token']
    response = client.post('/api/v1/auth/onboarding', json={'step': 'language', 'value': 'te'})
    assert response.json()['step'] == 'sign_in'
    response = client.post('/api/v1/auth/google', json={'credential': 'test-token'})
    assert response.status_code == 200, response.text
    client.headers['X-CSRF-Token'] = response.json()['csrf_token']
    for step, value in [('name', 'Owner'), ('business_name', 'New Shop'), ('phone_number', '')]:
        response = client.post('/api/v1/auth/onboarding', json={'step': step, 'value': value})
        assert response.status_code == 200, response.text
    assert response.status_code == 200, response.text
    return client, db, response.json()['session']['merchant_id'], claims


def test_subject_preferences_optional_phone_and_rls(account):
    client, db, mid, claims = account
    response = client.post('/api/v1/auth/settings', json={'preferred_language': 'hi', 'script_preference': 'Devanagari'})
    assert response.status_code == 200, response.text
    claims['email'] = 'changed@example.com'
    response = client.post('/api/v1/auth/google', json={'credential': 'new-token'})
    assert response.status_code == 200, response.text
    assert response.json()['merchant_id'] == mid
    assert response.json()['preferred_language'] == 'hi'
    assert client.get('/api/v1/auth/settings').json()['script_preference'] == 'Devanagari'
    with db.transaction(mid) as conn:
        row = conn.execute('SELECT * FROM merchants WHERE id=%s', (mid,)).fetchone()
        assert row['phone_e164'] is None and row['owner_email'] == claims['email']
    with db.transaction(str(uuid4())) as conn:
        assert conn.execute('SELECT id FROM merchants WHERE id=%s', (mid,)).fetchone() is None
    # A different verified subject with the same email never inherits this ledger.
    claims['sub'] = str(uuid4())
    response = client.post('/api/v1/auth/google', json={'credential': 'other-token'})
    assert response.json()['needs_onboarding'] and response.json()['merchant_id'] == ''


def test_phone_free_review_cancel_commit_and_retry(account):
    _, db, mid, _ = account
    proposed = TransactionCandidate(transaction_type='stock_added', validation_status='ACCEPTED',
        items=[dict(item_name='Cotton Shirt', variant_label='Unbranded', quantity=10, unit='pieces', default_unit_price=50)])
    staged = ledger.stage_candidate(mid, 'stock-input', proposed, source_channel='DASHBOARD', db=db)
    record = ledger.get_candidate_record(mid, staged.candidate_id, db=db)
    corrected = proposed.model_copy(deep=True)
    corrected.items[0].quantity = 12
    ledger.review_candidate(mid, staged.candidate_id, reviewed_by=mid, corrected_candidate=corrected,
        review_note='Twelve shirts', expected_snapshot_sha256=record['snapshot_sha256'], db=db)
    record = ledger.get_candidate_record(mid, staged.candidate_id, db=db)
    result = ledger.confirm_and_commit(mid, staged.candidate_id, confirmed_by=mid,
        confirmation_request_id='caller-generated-id', expected_snapshot_sha256=record['snapshot_sha256'], db=db)
    retry = ledger.confirm_and_commit(mid, staged.candidate_id, confirmed_by=mid,
        confirmation_request_id='caller-generated-id', expected_snapshot_sha256=record['snapshot_sha256'], db=db)
    assert result.txn_id == retry.txn_id and retry.idempotent_replay
    cancelled = ledger.stage_candidate(mid, 'cancel-input', proposed, source_channel='DASHBOARD', db=db)
    ledger.cancel_candidate(mid, cancelled.candidate_id, cancelled_by=mid, db=db)
    with db.transaction(mid) as conn:
        decisions = conn.execute('SELECT * FROM confirmations WHERE merchant_id=%s', (mid,)).fetchall()
        assert len(decisions) == 2
        assert all(str(r['actor_merchant_id']) == mid and r['actor_phone'] is None for r in decisions)
        reviews = conn.execute('SELECT * FROM candidate_reviews WHERE merchant_id=%s', (mid,)).fetchall()
        assert len(reviews) == 1 and str(reviews[0]['reviewed_by_merchant_id']) == mid
        sources = conn.execute('SELECT * FROM workflow_messages WHERE merchant_id=%s', (mid,)).fetchall()
        assert all(str(r['actor_merchant_id']) == mid and r['sender_phone'] is None for r in sources)
        assert conn.execute('SELECT quantity_on_hand FROM inventory_balances WHERE merchant_id=%s', (mid,)).fetchone()['quantity_on_hand'] == 12


def test_live_tool_and_socket_post_once_in_real_postgres(account, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from app.api.v1 import live_endpoints
    from app.services import confirmation
    from app.services.live_tools import LiveTools
    from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter
    from tests.test_live_voice import FakeAgent
    client, db, mid, _ = account
    monkeypatch.setattr(settings, 'GEMINI_LIVE_MODEL', 'offline-transport-test')
    monkeypatch.setattr(confirmation, '_service', confirmation.ConfirmationService(PostgresLedgerAdapter(db)))
    monkeypatch.setattr(live_endpoints, 'create_live_agent', FakeAgent)
    async def stage(call):
        async def emit(event): pass
        tools = LiveTools(mid, 'live-sql-test', emit)
        return await tools.propose_transaction(TransactionCandidate(transaction_type='stock_added',
            validation_status='ACCEPTED', items=[dict(item_name='Live Shirt', variant_label='Unbranded', quantity=2, unit='pieces', default_unit_price=50)]).model_dump_json(),
            SimpleNamespace(function_call_id=call, state={}), operation_id=call)
    proposed = asyncio.run(stage('proposal'))
    assert proposed['type'] == 'candidate.updated'
    assert ledger.get_inventory(mid, db=db) == []
    app = FastAPI()
    security.install_security(app)
    app.include_router(live_endpoints.router, prefix='/api/v1')
    live_client = TestClient(app)
    live_client.cookies.update(client.cookies)
    command = {'type': 'candidate.confirm', 'candidate_id': proposed['candidate_id'],
        'revision': proposed['revision'], 'request_id': 'same-intent'}
    results = []
    for _ in range(2):
        with live_client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
            ws.receive_json()
            ws.send_json(command)
            results.append(ws.receive_json())
            ws.send_json({'type': 'session.end'})
    assert results[0]['type'] == 'candidate.result', results
    assert results[0]['result']['transaction_id'] == results[1]['result']['transaction_id']
    assert ledger.get_inventory(mid, db=db)[0].current_stock == 2
    cancelled = asyncio.run(stage('cancel-proposal'))
    with live_client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
        ws.receive_json()
        ws.send_json({'type': 'candidate.cancel', 'candidate_id': cancelled['candidate_id'],
            'revision': 'stale', 'request_id': 'cancel'})
        assert ws.receive_json()['code'] == 'CANDIDATE_CONFLICT'
        ws.send_json({'type': 'candidate.cancel', 'candidate_id': cancelled['candidate_id'],
            'revision': cancelled['revision'], 'request_id': 'cancel'})
        result = ws.receive_json()
        assert result['type'] == 'candidate.result' and result['result'] == 'CANCELLED', result
        ws.send_json({'type': 'session.end'})
