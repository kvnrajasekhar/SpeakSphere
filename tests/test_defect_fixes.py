"""Targeted unit tests for defect fixes: inventory staging reuse, clarify 409, manual inventory adjust, stock_adjustment plan."""
import asyncio
import json
from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import dashboard_endpoints
from app.core.security import install_security
from app.schemas.transaction import LineItem, TransactionCandidate, TransactionType
from app.services import ledger
from app.services.confirmation import PostingResult, StoredCandidate
from app.services.live_tools import LiveTools
from tests.auth_helpers import configure_demo, sign_in


def test_stock_adjustment_maps_to_production_log_without_invoice():
    snap = TransactionCandidate(
        schema_version="1.1",
        transaction_type=TransactionType.STOCK_ADJUSTMENT,
        items=[LineItem(item_name="Rice bags", quantity=237, unit="bags")],
        validation_status="ACCEPTED",
    )
    plan = ledger._plan_from_snapshot(snap, date(2026, 12, 5))
    assert plan.kind == "stock_added"
    assert plan.intent.value == "PRODUCTION_LOG"
    assert plan.lines[0].quantity == Decimal("237.000")


def test_live_tools_reuses_inventory_candidate_across_turns(monkeypatch):
    monkeypatch.setattr('app.services.postgres_ledger.catalog_preflight', lambda m, c: (c, []))
    events = []

    async def emit(ev):
        events.append(ev)

    stored_initial = StoredCandidate(
        candidate_id="cand-inv-1",
        merchant_id="m-1",
        candidate=TransactionCandidate(
            schema_version="1.1",
            transaction_type=TransactionType.STOCK_ADDED,
            items=[LineItem(item_name="Sugar", quantity=10, unit="kg")],
            validation_status="ACCEPTED",
        ),
        revision="rev-1",
        expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
    )
    stored_revised = StoredCandidate(
        candidate_id="cand-inv-1",
        merchant_id="m-1",
        candidate=TransactionCandidate(
            schema_version="1.1",
            transaction_type=TransactionType.STOCK_ADDED,
            items=[LineItem(item_name="Sugar", quantity=237, unit="kg")],
            validation_status="ACCEPTED",
        ),
        revision="rev-2",
        expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
    )

    svc = MagicMock()
    svc.clock.return_value = datetime(2026, 12, 5, tzinfo=timezone.utc)
    svc.stage.return_value = stored_initial
    svc._owned.return_value = stored_initial
    svc.ledger.replace_reviewed_candidate.return_value = stored_revised

    monkeypatch.setattr("app.services.live_tools.get_confirmation_service", lambda: svc)

    tools = LiveTools("m-1", "conv-1", emit)

    async def run():
        ctx1 = SimpleNamespace(function_call_id="fc-1", state={})
        ctx2 = SimpleNamespace(function_call_id="fc-2", state={})
        p1 = json.dumps({
            "schema_version": "1.1",
            "transaction_type": "stock_added",
            "buyer_name": "ShouldBeCleared",
            "items": [{"item_name": "Sugar", "quantity": 10, "unit": "kg"}],
        })
        p2 = json.dumps({
            "schema_version": "1.1",
            "transaction_type": "stock_added",
            "items": [{"item_name": "Sugar", "quantity": 237, "unit": "kg"}],
        })
        r1 = await tools.resolve_or_stage_item(p1, ctx1)
        r2 = await tools.resolve_or_stage_item(p2, ctx2)
        return r1, r2

    r1, r2 = asyncio.run(run())
    assert r1["candidate_id"] == "cand-inv-1"
    assert r2["candidate_id"] == "cand-inv-1"
    assert r2["revision"] == "rev-2"
    assert svc.stage.call_count == 1
    assert svc.ledger.replace_reviewed_candidate.call_count == 1
    staged_cand = svc.stage.call_args.args[3]
    assert staged_cand.buyer_name is None
    assert staged_cand.total_amount is None


@pytest.fixture
def dashboard_client(monkeypatch):
    configure_demo(monkeypatch, "00000000-0000-0000-0000-000000000001")
    app = FastAPI()
    install_security(app)
    app.include_router(dashboard_endpoints.router, prefix="/api/v1")
    from app.core.security import router as auth_router
    app.include_router(auth_router, prefix="/api/v1")
    return TestClient(app)


def test_clarify_returns_409_for_terminal_and_stale_candidate(dashboard_client, monkeypatch):
    sign_in(dashboard_client)
    monkeypatch.setattr(
        dashboard_endpoints.ledger,
        "get_candidate_record",
        lambda m, c: {
            "merchant_id": m,
            "posting_status": "POSTED",
            "snapshot_sha256": "a" * 64,
        },
    )
    res_posted = dashboard_client.post(
        "/api/v1/dashboard/candidates/cand_1/clarify",
        json={"answer": "paid cash", "revision": "a" * 64},
    )
    assert res_posted.status_code == 409

    monkeypatch.setattr(
        dashboard_endpoints.ledger,
        "get_candidate_record",
        lambda m, c: {
            "merchant_id": m,
            "posting_status": "NEEDS_REVIEW",
            "snapshot_sha256": "b" * 64,
        },
    )
    res_stale = dashboard_client.post(
        "/api/v1/dashboard/candidates/cand_1/clarify",
        json={"answer": "paid cash", "revision": "a" * 64},
    )
    assert res_stale.status_code == 409


def test_manual_inventory_adjust_endpoint(dashboard_client, monkeypatch):
    monkeypatch.setattr(dashboard_endpoints.ledger, 'catalog_preflight', lambda m, c: (c, []))
    sign_in(dashboard_client)
    svc = MagicMock()
    svc.stage.return_value = StoredCandidate(
        candidate_id="cand-m-1",
        merchant_id="00000000-0000-0000-0000-000000000001",
        candidate=TransactionCandidate(
            schema_version="1.1",
            transaction_type=TransactionType.STOCK_ADDED,
            items=[LineItem(item_name="Tea", quantity=25, unit="boxes")],
            validation_status="ACCEPTED",
        ),
        revision="c" * 64,
        expires_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
    )
    svc.handle_confirmation.return_value = PostingResult(
        transaction_id="txn-m-1",
        amount_paid=Decimal("0.00"),
        credit_outstanding=Decimal("0.00"),
        inventory_balance={"prod-1": Decimal("25")},
        intent="PRODUCTION_LOG",
    )
    monkeypatch.setattr(dashboard_endpoints, "get_confirmation_service", lambda: svc)

    res = dashboard_client.post(
        "/api/v1/dashboard/inventory/adjust",
        json={"item_name": "Tea", "quantity": 25, "unit": "boxes", "request_id": "req-1"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["transaction_id"] == "txn-m-1"
    assert body["intent"] == "PRODUCTION_LOG"


def test_sale_clarifications_reuse_one_draft_and_preserve_known_item_facts(monkeypatch):
    monkeypatch.setattr('app.services.postgres_ledger.catalog_preflight', lambda m, c: (c, []))
    monkeypatch.setattr('app.services.postgres_ledger.customer_preflight', lambda m, c: c)
    from app.services.confirmation import ConfirmationService
    from tests.confirmation_stub import LedgerStub
    store = LedgerStub()
    monkeypatch.setattr('app.services.live_tools.get_confirmation_service', lambda: ConfirmationService(store))
    monkeypatch.setattr('app.services.postgres_ledger.missing_sale_items', lambda *args: [])
    events = []
    async def emit(event):
        events.append(event)
    tools = LiveTools('merchant', 'conversation', emit)
    state = {}
    async def run():
        results = []
        for index, facts in enumerate([
            {'items': [{'item_name': 'Rice', 'unit': 'kg'}]},
            {'items': [{'item_name': 'Rice', 'quantity': 2, 'unit_price': 50}]},
            {'buyer_name': 'Ravi', 'total_amount': 100, 'payments': [{'method': 'cash', 'amount': 100}]},
        ]):
            results.append(await tools.resolve_or_stage_item(json.dumps({'transaction_type': 'sale', **facts}),
                SimpleNamespace(function_call_id=str(index), state=state), operation_id='sale-1'))
        return results
    results = asyncio.run(run())
    assert len({r['candidate_id'] for r in results}) == len(store.rows) == 1
    assert results[-1]['candidate']['items'][0]['quantity'] == 2
    assert results[-1]['candidate']['items'][0]['unit'] == 'kg'
    assert results[-1]['candidate']['buyer_name'] == 'Ravi'
    assert state['active_candidate_id'] == results[0]['candidate_id']
    assert store.post_count == 0
    from dataclasses import replace
    candidate_id = results[0]['candidate_id']
    store.rows[candidate_id] = replace(store.rows[candidate_id], status='COMMITTED')
    replay = asyncio.run(tools.resolve_or_stage_item(
        json.dumps({'transaction_type': 'sale'}), SimpleNamespace(function_call_id='late-retry', state=state),
        operation_id=results[-1]['operation_id']))
    assert replay['status'] == 'POSTED' and len(store.rows) == 1
    assert state['active_candidate_id'] is None


def test_unlisted_sale_requires_inventory_details_before_staging(monkeypatch):
    monkeypatch.setattr('app.services.postgres_ledger.missing_sale_items', lambda *args: ['Rice'])
    svc = MagicMock()
    monkeypatch.setattr('app.services.live_tools.get_confirmation_service', lambda: svc)
    async def emit(event):
        pass
    tools = LiveTools('merchant', 'conversation', emit)
    result = asyncio.run(tools.resolve_or_stage_item(
        json.dumps({'transaction_type': 'sale', 'items': [{'item_name': 'Rice'}]}),
        SimpleNamespace(function_call_id='first', state={})))
    assert result['status'] == 'NEW_ITEM_REQUIRED'
    assert 'unit and standard selling price first' in result['message']
    svc.stage.assert_not_called()


def test_clarification_uses_stored_candidate_without_live_session(dashboard_client, monkeypatch):
    from app.schemas.transaction import ExtractionResponse
    sign_in(dashboard_client)
    candidate = TransactionCandidate(transaction_type='stock_added', items=[LineItem(item_name='Rice', quantity=3, unit='kg')])
    document = {'merchant_id': '00000000-0000-0000-0000-000000000001',
                'posting_status': 'NEEDS_REVIEW', 'snapshot_sha256': 'a' * 64,
                'extracted_snapshot': candidate.model_dump(mode='json')}
    monkeypatch.setattr(dashboard_endpoints.ledger, 'get_candidate_record', lambda *args: document)
    monkeypatch.setattr('app.services.interpreter.InterpreterService.interpret',
                        lambda *args, **kwargs: ExtractionResponse(transactions=[candidate]))
    review = MagicMock(return_value=SimpleNamespace(candidate_id='candidate-1', posting_status='PENDING_CONFIRMATION'))
    monkeypatch.setattr(dashboard_endpoints.ledger, 'review_candidate', review)
    response = dashboard_client.post('/api/v1/dashboard/candidates/candidate-1/clarify',
                                     json={'answer': 'three kg', 'revision': 'a' * 64})
    assert response.status_code == 200, response.text
    assert response.json()['candidate']['items'][0]['quantity'] == 3
    assert review.call_args.kwargs['expected_snapshot_sha256'] == 'a' * 64
