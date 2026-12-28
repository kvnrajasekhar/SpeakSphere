"""The voice agent can answer about finished drafts and start a new one after a cancel."""
import asyncio
from types import SimpleNamespace

from app.schemas.transaction import TransactionCandidate
from app.services import live_tools, postgres_ledger as ledger, reversal
from app.services.confirmation import AuthenticatedMerchant, configure_confirmation, get_confirmation_service
from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter
from tests.test_identity_postgres import account
from tests.test_risk_analyst import credit_sale, post


async def emit(event):
    pass


def test_cancelled_draft_is_reported_and_the_same_operation_starts_a_new_one(account, monkeypatch):
    _, db, mid, _ = account
    ledger.create_inventory_item(mid, 'Turmeric', 'pieces', 10, variant_label='Unbranded', reorder_level=0, db=db)
    configure_confirmation(PostgresLedgerAdapter(db))
    monkeypatch.setattr(ledger, 'get_db', lambda: db)
    tools = live_tools.LiveTools(mid, 'conversation', emit)
    sale = credit_sale(total=5000, paid=1000, item='Turmeric')

    first, _ = tools._stage_or_revise_sync(sale, 'op', 'fallback')
    assert asyncio.run(tools.recent_drafts())['drafts'][0]['status'] == 'WAITING'
    get_confirmation_service().handle_confirmation(
        AuthenticatedMerchant(mid), first.candidate_id, 'cancel', 'cancel-1', expected_revision=first.revision)
    [draft] = asyncio.run(tools.recent_drafts())['drafts']
    assert (draft['status'], draft['customer'], draft['items'][0]['item_name']) == ('CANCELLED', sale.buyer_name, 'Turmeric')

    second, _ = tools._stage_or_revise_sync(sale, 'op', 'fallback')
    assert second.candidate_id != first.candidate_id and second.status == 'AWAITING_CONFIRMATION'
    get_confirmation_service().handle_confirmation(
        AuthenticatedMerchant(mid), second.candidate_id, 'confirm', 'confirm-1', expected_revision=second.revision)
    # A saved sale is never drafted twice by a repeated call.
    assert tools._stage_or_revise_sync(sale, 'op', 'fallback')[0].candidate_id == second.candidate_id
    assert [d['status'] for d in ledger.recent_drafts(mid)] == ['SAVED', 'CANCELLED']


def test_undone_sale_is_not_reported_as_saved(account):
    _, db, mid, _ = account
    ledger.create_inventory_item(mid, 'Turmeric', 'pieces', 10, variant_label='Unbranded', reorder_level=0, db=db)
    txn_id = post(db, mid, credit_sale(total=5000, paid=1000, item='Turmeric'), 'sale').txn_id
    staged = reversal.stage(mid, txn_id, 'undo', db=db)
    reversal.confirm(mid, staged['candidate_id'], staged['revision'], 'undo-confirm', db=db)
    assert [d['status'] for d in ledger.recent_drafts(mid, db=db)] == ['UNDONE']


def test_new_connection_changes_the_waiting_draft_instead_of_adding_one(account, monkeypatch):
    _, db, mid, _ = account
    ledger.create_inventory_item(mid, 'Rice', 'pieces', 600, variant_label='Unbranded', reorder_level=0, db=db)
    configure_confirmation(PostgresLedgerAdapter(db))
    monkeypatch.setattr(ledger, 'get_db', lambda: db)

    def rice(quantity):
        total = quantity * 600
        return TransactionCandidate(transaction_type='sale', validation_status='ACCEPTED', buyer_name='Ramesh',
            items=[dict(item_name='Rice', variant_label='Unbranded', quantity=quantity, unit='pieces', unit_price=600, line_total=total)],
            total_amount=total, amount_paid=total, payments=[dict(method='cash', amount=total)], payment_status='paid').model_dump_json()

    context = SimpleNamespace(function_call_id='call', state={})
    before = asyncio.run(live_tools.LiveTools(mid, 'before-reload', emit)._stage(rice(5), context, 'test', operation_id='op'))
    tools = live_tools.LiveTools(mid, 'after-reload', emit)
    [waiting] = asyncio.run(tools.recent_drafts())['drafts']
    after = asyncio.run(tools._stage(rice(6), context, 'test', operation_id=waiting['operation_id']))
    assert after['candidate_id'] == before['candidate_id'] and after['status'] == 'PENDING_CONFIRMATION'
    [draft] = ledger.recent_drafts(mid)
    assert ([item['quantity'] for item in draft['items']], draft['total']) == ([6], 3600)
