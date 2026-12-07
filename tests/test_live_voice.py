"""Offline Live protocol/ADK tests. No Google call or database mutation."""
import asyncio
from types import SimpleNamespace
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.core.security import install_security, router as auth_router
from app.api.v1 import live_endpoints as live
from app.services.live_agent import BoundedLiveQueue, LiveAgent
from config import settings
from tests.auth_helpers import configure_demo, sign_in

@pytest.fixture
def client(monkeypatch):
    configure_demo(monkeypatch, '00000000-0000-0000-0000-000000000001')
    monkeypatch.setattr(settings, 'GEMINI_LIVE_MODEL', 'configured-test-model')
    app = FastAPI()
    install_security(app)
    app.include_router(auth_router, prefix='/api/v1')
    app.include_router(live.router, prefix='/api/v1')
    return TestClient(app)

class FakeAgent:
    def __init__(self, *args):
        self.session_id = 'test-conversation'
        self.queue = BoundedLiveQueue()
        self.closed = False
    async def start(self): pass
    async def close(self):
        self.closed = True
        self.queue.close()
    async def events(self):
        while True:
            request = await self.queue.get()
            if request.content:
                yield SimpleNamespace(interrupted=True, input_transcription=None,
                    output_transcription=SimpleNamespace(text='Hello', finished=True),
                    content=None, turn_complete=True, error_code=None)
            elif request.blob:
                yield SimpleNamespace(interrupted=False, input_transcription=None, output_transcription=None,
                    content=SimpleNamespace(parts=[SimpleNamespace(inline_data=request.blob)]),
                    turn_complete=False, error_code=None)


def test_live_requires_cookie_origin_and_completed_identity(client):
    from starlette.websockets import WebSocketDisconnect
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}): pass
    sign_in(client)
    for headers, path in [({}, '/api/v1/voice/live'), ({'Origin': 'https://evil.invalid'}, '/api/v1/voice/live'),
            ({'Origin': 'http://testserver'}, '/api/v1/voice/live?merchant_id=other')]:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(path, headers=headers): pass


def test_full_duplex_text_audio_interrupt_and_cleanup(client, monkeypatch):
    instances = []
    def factory(*args):
        agent = FakeAgent(*args)
        instances.append(agent)
        return agent
    monkeypatch.setattr(live, 'create_live_agent', factory)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
        assert ws.receive_json()['type'] == 'session.ready'
        ws.send_json({'type': 'text', 'text': 'Hello'})
        assert ws.receive_json()['type'] == 'audio.interrupted'
        assert ws.receive_json()['text'] == 'Hello'
        assert ws.receive_json()['type'] == 'turn.complete'
        ws.send_bytes(b'\x00\x01' * 100)
        assert ws.receive_json()['type'] == 'audio'
        assert ws.receive_bytes() == b'\x00\x01' * 100
        ws.send_json({'type': 'session.end'})
    assert instances[0].closed


def test_invalid_frame_closes_safely(client, monkeypatch):
    from starlette.websockets import WebSocketDisconnect
    monkeypatch.setattr(live, 'create_live_agent', FakeAgent)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
        ws.receive_json()
        ws.send_bytes(b'x')
        with pytest.raises(WebSocketDisconnect) as caught: ws.receive_json()
        assert caught.value.code == 1008


def test_disabled_model_is_explicit(client, monkeypatch):
    monkeypatch.setattr(settings, 'GEMINI_LIVE_MODEL', '')
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
        assert ws.receive_json()['code'] == 'LIVE_NOT_CONFIGURED'


def test_queue_capacity_and_real_adk_lifecycle(monkeypatch):
    monkeypatch.setattr(settings, 'GEMINI_LIVE_MODEL', 'test-model')
    async def check():
        from google.genai import types
        agent = LiveAgent('merchant', 'conversation', 'te', 'Telugu', lambda event: None)
        assert 'never show or read aloud' in agent.agent.instruction
        assert 'raw tool JSON' in agent.agent.instruction
        assert 'warnings, ID and revision' not in agent.agent.instruction
        await agent.start()
        for _ in range(64): agent.queue.send_content(types.Content(parts=[types.Part(text='test')]))
        with pytest.raises(asyncio.QueueFull): agent.queue.send_content(types.Content(parts=[]))
        assert {tool.__name__ for tool in agent.agent.tools} == {
            'resolve_or_stage_item','validate_split_payment_and_credit','commit_transaction','revert_transaction','inventory', 'create_inventory_item', 'edit_inventory_item'}
        await agent.close()
        assert agent.queue.closed
    asyncio.run(check())


def test_confirmation_command_passes_exact_revision(client, monkeypatch):
    from unittest.mock import MagicMock
    service = MagicMock()
    service.handle_confirmation.return_value = {'posting_status': 'COMMITTED'}
    monkeypatch.setattr(live, 'get_confirmation_service', lambda: service)
    monkeypatch.setattr(live, 'create_live_agent', FakeAgent)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
        ws.receive_json()
        ws.send_json({'type': 'candidate.confirm', 'candidate_id': 'candidate', 'revision': 'reviewed-hash', 'request_id': 'intent-1'})
        assert ws.receive_json()['type'] == 'candidate.result'
        ws.send_json({'type': 'session.end'})
    assert service.handle_confirmation.call_args.kwargs['expected_revision'] == 'reviewed-hash'
    assert service.handle_confirmation.call_args.args[3] == 'voice:intent-1'


def test_retired_webhook_and_send_routes():
    from app.main import create_app
    app = create_app()
    client = TestClient(app)
    assert client.get('/webhook').status_code == 404
    assert client.post('/api/v1/send', json={}).status_code == 404

def test_stale_confirmation_rejected_before_posting():
    from app.services.confirmation import ConfirmationService, AuthenticatedMerchant, ConfirmationError
    from tests.confirmation_stub import LedgerStub
    from app.schemas.transaction import TransactionCandidate
    ledger = LedgerStub()
    service = ConfirmationService(ledger)
    merchant = AuthenticatedMerchant('tenant')
    candidate = TransactionCandidate(transaction_type='stock_added', validation_status='ACCEPTED',
        items=[dict(item_name='Shirt', quantity=2, unit='pieces')])
    row = service.stage(merchant, 'event', 0, candidate)
    with pytest.raises(ConfirmationError, match='revision changed'):
        service.handle_confirmation(merchant, row.candidate_id, 'confirm', 'confirm', expected_revision='stale')
    assert ledger.post_count == 0


def test_tool_proposal_never_commits(monkeypatch):
    monkeypatch.setattr('app.services.postgres_ledger.catalog_preflight', lambda m, c: (c, []))
    from unittest.mock import MagicMock
    from app.services import live_tools
    from app.services.confirmation import ConfirmationService
    from tests.confirmation_stub import LedgerStub
    ledger = LedgerStub()
    monkeypatch.setattr(live_tools, 'get_confirmation_service', lambda: ConfirmationService(ledger))
    async def check():
        events = []
        async def emit(event): events.append(event)
        tools = live_tools.LiveTools('tenant', 'connection', emit)
        candidate = '{"transaction_type":"stock_added","validation_status":"ACCEPTED","items":[{"item_name":"Shirt","quantity":2,"unit":"pieces"}]}'
        context = SimpleNamespace(function_call_id='call', state={})
        result = await tools.propose_transaction(candidate, context)
        assert result['type'] == 'candidate.updated'
        retry = await tools.propose_transaction(candidate, context)
        assert retry['candidate_id'] == result['candidate_id']
        assert ledger.post_count == 0 and len(ledger.rows) == 1
        denied = await tools.commit_transaction(result['candidate_id'],result['revision'])
        assert denied['status'] == 'CONFIRMATION_REQUIRED'
        assert ledger.post_count == 0
    asyncio.run(check())


def test_session_limit_reports_recovery_and_cleans_up(client,monkeypatch):
    monkeypatch.setattr(live,'create_live_agent',FakeAgent)
    monkeypatch.setattr(live,'MAX_SESSION_SECONDS',0.05)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live',headers={'Origin':'http://testserver'}) as ws:
        assert ws.receive_json()['type']=='session.ready'
        event=ws.receive_json()
        assert event['type']=='session.expired' and event['retryable']
        assert event['recovery_url']=='/api/v1/workflow/recovery'


def test_idle_session_reports_expiry_instead_of_provider_failure(client, monkeypatch, caplog):
    monkeypatch.setattr(live, 'create_live_agent', FakeAgent)
    monkeypatch.setattr(live, 'IDLE_SECONDS', 0.05)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
        assert ws.receive_json()['type'] == 'session.ready'
        assert ws.receive_json()['type'] == 'session.expired'
    assert 'Live session failed' not in caplog.text


def test_audio_turn_telemetry_over_socket(client,monkeypatch):
    monkeypatch.setattr(live,'create_live_agent',FakeAgent)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live',headers={'Origin':'http://testserver'}) as ws:
        ws.receive_json()
        ws.send_json({'type':'speech.end'})
        ws.send_bytes(b'\x00\x01'*100)
        assert ws.receive_json()['type']=='audio'
        ws.receive_bytes()
        event=ws.receive_json()
        assert event['type']=='telemetry' and event['latency_ms']>=0
        assert event['interrupted'] is False and event['tool_trace']==[]
        ws.send_json({'type':'session.end'})
