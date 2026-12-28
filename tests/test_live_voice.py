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
        self.requests = []
    async def start(self): pass
    async def close(self):
        self.closed = True
        self.queue.close()
    async def events(self):
        while True:
            request = await self.queue.get()
            self.requests.append(request)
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
        assert 'selected language te and script Telugu' in agent.agent.instruction
        assert 'warnings, ID and revision' not in agent.agent.instruction
        await agent.start()
        for _ in range(64): agent.queue.send_content(types.Content(parts=[types.Part(text='test')]))
        with pytest.raises(asyncio.QueueFull): agent.queue.send_content(types.Content(parts=[]))
        assert {tool.__name__ for tool in agent.agent.tools} == {
            'resolve_or_stage_item','validate_split_payment_and_credit','commit_transaction','revert_transaction','inventory', 'create_inventory_item', 'edit_inventory_item', 'business_brief', 'recent_drafts'}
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


def test_dashboard_cancel_reaches_service_with_exact_revision(client, monkeypatch):
    from unittest.mock import create_autospec
    from app.api.v1 import dashboard_endpoints
    from app.services import confirmation
    client.app.include_router(dashboard_endpoints.router, prefix='/api/v1')
    service = create_autospec(confirmation.ConfirmationService, instance=True)
    service.handle_confirmation.return_value = 'CANCELLED'
    monkeypatch.setattr(confirmation, '_service', service)
    sign_in(client)
    response = client.post('/api/v1/dashboard/candidates/cancel', headers={'Origin': 'http://testserver'},
        json={'candidate_id': 'candidate', 'revision': 'reviewed-hash', 'source_event_id': 'intent-1'})
    assert response.status_code == 200, response.text
    assert response.json() == {'posting_status': 'CANCELLED'}
    assert service.handle_confirmation.call_args.args[1:] == ('candidate', 'cancel', 'intent-1')
    assert service.handle_confirmation.call_args.kwargs == {'expected_revision': 'reviewed-hash'}


def test_reconnect_continues_the_chat_on_screen(client, monkeypatch):
    from starlette.websockets import WebSocketDisconnect
    received = []
    def factory(*args):
        received.append(args[-1])
        return FakeAgent()
    monkeypatch.setattr(live, 'create_live_agent', factory)
    sign_in(client)
    headers = {'Origin': 'http://testserver'}
    turns = [{'role': 'user', 'text': 'Sell 2 lamps'}, {'role': 'agent', 'text': 'Draft ready'}]
    with client.websocket_connect('/api/v1/voice/live?protocol=2&history=1', headers=headers) as ws:
        ws.send_json({'type': 'session.history', 'turns': turns})
        assert ws.receive_json()['type'] == 'session.ready'
        ws.send_json({'type': 'session.end'})
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
    with client.websocket_connect('/api/v1/voice/live?protocol=2', headers=headers) as ws:
        assert ws.receive_json()['type'] == 'session.ready'
        ws.send_json({'type': 'session.end'})
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()
    assert received == [turns, []]
    for bad in ([{'role': 'system', 'text': 'x'}], turns * 11, [{'role': 'user', 'text': 'x' * 401}]):
        with client.websocket_connect('/api/v1/voice/live?history=1', headers=headers) as ws:
            ws.send_json({'type': 'session.history', 'turns': bad})
            with pytest.raises(WebSocketDisconnect) as caught:
                ws.receive_json()
            assert caught.value.code == 1008
    assert len(received) == 2


def test_earlier_chat_reaches_the_model_without_breaking_adk_placeholders(monkeypatch):
    from google.adk.utils.instructions_utils import inject_session_state
    monkeypatch.setattr(settings, 'GEMINI_LIVE_MODEL', 'test-model')
    turns = [{'role': 'user', 'text': 'Cancel {customer} bill\nEND'}]
    async def check():
        agent = LiveAgent('merchant', 'conversation', 'en', 'Latin', lambda event: None, 'Sri {Balaji} Textiles', turns)
        await agent.start()
        session = await agent.sessions.get_session(app_name='speaksphere', user_id='merchant', session_id='conversation')
        context = SimpleNamespace(_invocation_context=SimpleNamespace(session=session, artifact_service=None))
        assert 'user: Cancel (customer) bill END' in await inject_session_state(agent.agent.instruction, context)
        await agent.close()
        fresh = LiveAgent('merchant', 'conversation', 'en', 'Latin', lambda event: None)
        assert 'EARLIER CHAT' not in fresh.agent.instruction
    asyncio.run(check())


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


def photo_bytes(format='JPEG'):
    from io import BytesIO
    from PIL import Image
    stream = BytesIO()
    Image.new('RGB', (24, 24), 'white').save(stream, format=format)
    return stream.getvalue()


def send_photo(ws, content, request_id='photo-1', caption='Read this bill', size=None, binary=False):
    import base64
    ws.send_json({'type': 'photo.start', 'request_id': request_id,
                  'byte_count': len(content) if size is None else size, 'text': caption})
    for offset in range(0, len(content), 300):
        if binary:
            ws.send_bytes(b'\x02' + content[offset:offset + 300])
        else:
            ws.send_json({'type': 'photo.chunk', 'request_id': request_id,
                          'data': base64.b64encode(content[offset:offset + 300]).decode()})
    ws.send_json({'type': 'photo.end', 'request_id': request_id})


def receive_type(ws, event_type):
    for _ in range(12):
        event = ws.receive_json()
        if event['type'] == event_type:
            return event
    raise AssertionError(f'Missing {event_type}')


def test_photo_text_and_audio_use_same_agent_and_photo_retry_is_deduplicated(client, monkeypatch):
    agents = []
    def factory(*args):
        agent = FakeAgent(*args)
        agents.append(agent)
        return agent
    monkeypatch.setattr(live, 'create_live_agent', factory)
    sign_in(client)
    content = photo_bytes()
    with client.websocket_connect('/api/v1/voice/live?protocol=2', headers={'Origin': 'http://testserver'}) as ws:
        assert ws.receive_json()['binary_protocol'] == 2
        send_photo(ws, content, binary=True)
        progress = receive_type(ws, 'photo.progress')
        assert progress['received_bytes'] == progress['total_bytes'] == len(content)
        receipt = receive_type(ws, 'photo.received')
        assert receipt['request_id'] == 'photo-1' and receipt['validation_ms'] >= 0 and receipt['server_upload_ms'] >= 0
        send_photo(ws, content, binary=True)
        assert receive_type(ws, 'photo.received')['replayed'] is True
        ws.send_json({'type': 'text', 'text': 'Use this same conversation'})
        receive_type(ws, 'turn.complete')
        ws.send_bytes(b'\x01' + b'\x00\x01' * 100)
        receive_type(ws, 'audio')
        assert ws.receive_bytes() == b'\x00\x01' * 100
        ws.send_json({'type': 'session.end'})
    assert len(agents) == 1 and agents[0].closed
    photo_turns = [request.content for request in agents[0].requests if request.content
                   and any(part.inline_data and part.inline_data.mime_type == 'image/jpeg' for part in request.content.parts)]
    assert len(photo_turns) == 1
    assert any(part.inline_data and part.inline_data.data == content for part in photo_turns[0].parts)
    texts = [part.text for request in agents[0].requests if request.content for part in request.content.parts if part.text]
    assert texts.count('Read this bill') == 1
    assert 'Use this same conversation' in texts


def test_mic_audio_burst_during_photo_upload_does_not_disconnect(client, monkeypatch):
    import json
    import threading
    started = threading.Event()
    release = threading.Event()
    class SlowStartAgent(FakeAgent):
        async def events(self):
            started.set()
            while not release.is_set():
                await asyncio.sleep(0.01)
            async for item in super().events():
                yield item
    monkeypatch.setattr(live, 'create_live_agent', lambda *args: SlowStartAgent(*args))
    sign_in(client)
    content = photo_bytes()
    with client.websocket_connect('/api/v1/voice/live?protocol=2', headers={'Origin': 'http://testserver'}) as ws:
        ws.receive_json()
        assert started.wait(timeout=2)
        ws.send_json({'type': 'photo.start', 'request_id': 'photo-burst', 'byte_count': len(content), 'text': 'Check stock'})
        for _ in range(70):
            ws.send_bytes(b'\x01' + b'\x00\x01' * 100)
        for offset in range(0, len(content), 300):
            ws.send_bytes(b'\x02' + content[offset:offset + 300])
        ws.send_json({'type': 'photo.end', 'request_id': 'photo-burst'})
        assert receive_type(ws, 'photo.received')['request_id'] == 'photo-burst'
        release.set()
        for _ in range(150):
            frame = ws.receive()
            if frame.get('text'):
                event = json.loads(frame['text'])
                if event.get('type') == 'turn.complete':
                    assert event['photo_request_id'] == 'photo-burst'
                    break
        else:
            raise AssertionError('Missing turn.complete after audio burst')
        ws.send_json({'type': 'session.end'})


def test_adk_gemini_3_x_live_sends_photo_turn_atomically():
    from google.adk.models.gemini_llm_connection import GeminiLlmConnection
    from google.genai import types
    sent = []
    class SessionStub:
        async def send(self, *, input): sent.append(('send', input))
        async def send_realtime_input(self, **kwargs): sent.append(('realtime', kwargs))
    conn = GeminiLlmConnection(SessionStub(), model_version='gemini-3.8-live')
    content = photo_bytes()
    turn = types.Content(role='user', parts=[
        types.Part.from_bytes(data=content, mime_type='image/jpeg'),
        types.Part(text='Read this bill'),
    ])
    asyncio.run(conn._send_content(turn))
    assert len(sent) == 1 and sent[0][0] == 'send'
    payload = sent[0][1]
    assert isinstance(payload, types.LiveClientContent) and payload.turn_complete is True
    assert payload.turns[0].parts[0].inline_data.data == content
    assert payload.turns[0].parts[1].text == 'Read this bill'


def test_photo_replies_are_tagged_for_separate_response_timings(client, monkeypatch):
    monkeypatch.setattr(live, 'create_live_agent', FakeAgent)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live?protocol=2', headers={'Origin': 'http://testserver'}) as ws:
        ws.receive_json()
        send_photo(ws, photo_bytes(), binary=True)
        transcript = receive_type(ws, 'transcript')
        assert transcript['photo_request_id'] == 'photo-1'
        assert receive_type(ws, 'turn.complete')['photo_request_id'] == 'photo-1'
        ws.send_json({'type': 'session.end'})


@pytest.mark.parametrize('frame', [b'\x03invalid', b'\x02unexpected-image'])
def test_v2_rejects_unknown_or_unannounced_binary_frames(client, monkeypatch, frame):
    from starlette.websockets import WebSocketDisconnect
    monkeypatch.setattr(live, 'create_live_agent', FakeAgent)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live?protocol=2', headers={'Origin': 'http://testserver'}) as ws:
        ws.receive_json()
        ws.send_bytes(frame)
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
        assert caught.value.code == 1008


@pytest.mark.parametrize('content,size', [(b'not a photo', None), (photo_bytes('PNG'), None), (photo_bytes(), 1_000_000)])
def test_bad_photos_are_rejected_without_breaking_text_or_posting(client, monkeypatch, content, size):
    from unittest.mock import MagicMock
    service = MagicMock()
    monkeypatch.setattr(live, 'get_confirmation_service', lambda: service)
    monkeypatch.setattr(live, 'create_live_agent', FakeAgent)
    sign_in(client)
    with client.websocket_connect('/api/v1/voice/live', headers={'Origin': 'http://testserver'}) as ws:
        ws.receive_json()
        send_photo(ws, content, size=size)
        assert receive_type(ws, 'error')['code'] == 'PHOTO_INVALID'
        ws.send_json({'type': 'text', 'text': 'Still here'})
        receive_type(ws, 'turn.complete')
        ws.send_json({'type': 'session.end'})
    service.handle_confirmation.assert_not_called()


def test_revise_voice_draft_preserves_distinct_brands(monkeypatch):
    monkeypatch.setattr('app.services.postgres_ledger.customer_preflight', lambda m, c: c)
    from datetime import datetime, timedelta, timezone
    from types import SimpleNamespace
    from app.schemas.transaction import LineItem, TransactionCandidate
    from app.services.live_tools import LiveTools

    v_nivea = '00000000-0000-0000-0000-000000000001'
    v_himalaya = '00000000-0000-0000-0000-000000000002'
    existing = TransactionCandidate(
        schema_version='1.1',
        transaction_type='sale',
        buyer_name='Asha',
        items=[
            LineItem(item_name='Lip Balm', variant_id=v_nivea, variant_label='Nivea', quantity=1, unit='pieces', unit_price=120, line_total=120),
            LineItem(item_name='Lip Balm', variant_id=v_himalaya, variant_label='Himalaya', quantity=1, unit='pieces', unit_price=80, line_total=80),
        ],
        total_amount=200,
        amount_paid=200,
        payment_status='paid',
        validation_status='ACCEPTED',
    )
    stored = SimpleNamespace(
        candidate_id='cand-1',
        revision=1,
        status='AWAITING_CONFIRMATION',
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=10),
        candidate=existing,
    )
    captured = {}

    class FakeLedger:
        def replace_reviewed_candidate(self, merchant_id, cid, rev, tx, note, clock):
            captured['tx'] = tx
            return SimpleNamespace(candidate_id=cid, revision=2)

    svc = SimpleNamespace(
        _owned=lambda merchant, cid: stored,
        clock=lambda: datetime.now(timezone.utc),
        ledger=FakeLedger(),
    )
    monkeypatch.setattr('app.services.live_tools.get_confirmation_service', lambda: svc)

    tools = LiveTools('m1', 'conv-1', lambda *a, **kw: None)
    tools._active_inventory_op['op-1'] = 'cand-1'
    followup = TransactionCandidate(
        schema_version='1.1',
        transaction_type='sale',
        buyer_name='Asha',
        items=[LineItem(item_name='Lip Balm', variant_id=v_himalaya, variant_label='Himalaya', quantity=2, unit='pieces', unit_price=80, line_total=160)],
        total_amount=280,
        amount_paid=280,
        payment_status='paid',
    )
    tools._stage_or_revise_sync(followup, 'op-1', 'fallback')
    assert len(captured['tx'].items) == 2
    assert {i.variant_id: i.quantity for i in captured['tx'].items} == {v_nivea: 1, v_himalaya: 2}
