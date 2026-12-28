"""A supplier bill photo becomes one reviewed stock draft, and the same bill is never added twice."""
import asyncio
import json
from decimal import Decimal
from types import SimpleNamespace

import pytest

from app.services import live_tools, postgres_ledger as ledger, reversal
from app.services.confirmation import AuthenticatedMerchant, configure_confirmation, get_confirmation_service
from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter
from tests.test_identity_postgres import account

RICE = dict(item_name='Rice', quantity=10, unit='bags', unit_cost=550)
SOAP = dict(item_name='Soap', variant_label='Lux', quantity=2, unit='boxes', unit_cost=480, units_per_pack=24,
            stock_unit='pieces', default_unit_price=28, reorder_level=10)


async def emit(event):
    pass


@pytest.fixture
def shop(account, monkeypatch):
    _, db, mid, _ = account
    ledger.create_inventory_item(mid, 'Rice', 'bags', 620, variant_label='Unbranded', unit_cost=500, reorder_level=2, db=db)
    configure_confirmation(PostgresLedgerAdapter(db))
    monkeypatch.setattr(ledger, 'get_db', lambda: db)
    tools = live_tools.LiveTools(mid, 'conversation', emit)

    def stage(*items, op=None, tools=tools, **facts):
        body = {'transaction_type': 'stock_added', 'supplier_bill': True, 'supplier_name': 'Sri Traders',
                'invoice_number': '451', 'transaction_date': '2026-12-20', 'validation_status': 'ACCEPTED', **facts, 'items': list(items)}
        return asyncio.run(tools._stage(json.dumps(body), SimpleNamespace(function_call_id='call', state={}), 'test', operation_id=op))

    def confirm(result):
        return get_confirmation_service().handle_confirmation(AuthenticatedMerchant(mid), result['candidate_id'], 'confirm',
            f"confirm-{result['candidate_id']}", expected_revision=result['revision'])

    def stock():
        return {r.item_name: (r.current_stock, r.unit_cost, r.default_unit_price, r.unit) for r in ledger.get_inventory(mid)}
    return SimpleNamespace(db=db, mid=mid, stage=stage, confirm=confirm, stock=stock)


def lines(result):
    return {i['item_name']: (i['quantity'], i['unit'], i['unit_cost']) for i in result['candidate']['items']}


def test_bill_adds_stock_converts_boxes_and_updates_cost_only_after_confirmation(shop):
    draft = shop.stage(RICE, SOAP)
    assert draft['status'] == 'PENDING_CONFIRMATION' and 'notice' not in draft
    assert lines(draft) == {'Rice': (10, 'bags', 550), 'Soap': (48, 'pieces', 20)}
    assert [i['previous_unit_cost'] for i in draft['candidate']['items']] == [500, None]
    assert shop.stock() == {'Rice': (0, 500, 620, 'bags')}
    shop.confirm(draft)
    assert shop.stock() == {'Rice': (10, 550, 620, 'bags'), 'Soap': (48, 20, 28, 'pieces')}
    day = ledger.get_daily_summary(shop.mid)
    assert (day.sales_total, day.total_receivables_outstanding) == (0, 0)


def test_every_gap_is_reported_together_and_nothing_is_staged(shop):
    result = shop.stage(dict(item_name='Rice', quantity=2, unit='boxes', unit_cost=1), dict(item_name='Soap', unit='pieces', unit_cost=20), RICE)
    assert result['status'] == 'BILL_DETAILS_REQUIRED'
    messages = [(c['item_name'], c['status'], c['message']) for c in result['choices']]
    assert messages[0][:2] == ('Rice', 'UNIT_MISMATCH')
    assert all(word in messages[1][2] for word in ('selling price', 'brand', 'low-stock')) and 'quantity' in messages[2][2]
    assert len(messages) == 3 and ledger.recent_drafts(shop.mid) == []
    assert shop.stage(dict(RICE, unit_cost=None))['status'] == 'ITEM_DETAILS_REQUIRED'


def test_repeated_bill_is_blocked_until_the_first_is_undone(shop):
    saved = shop.confirm(shop.stage(RICE))
    for facts in ({}, {'supplier_name': 'SRI TRADERS PVT. LTD.', 'invoice_number': ' 451 '}, {'supplier_name': 'Shri Trader'},
                  {'transaction_type': 'purchase'}, {'op': 'another'}):
        again = shop.stage(RICE, **facts)
        assert again['status'] == 'DUPLICATE_BILL' and '451' in again['message'], facts
    assert shop.stage(RICE, supplier_name='Lakshmi Agencies')['status'] == 'PENDING_CONFIRMATION'
    staged = reversal.stage(shop.mid, saved.transaction_id, 'undo', db=shop.db)
    reversal.confirm(shop.mid, staged['candidate_id'], staged['revision'], 'undo', db=shop.db)
    redo = shop.stage(RICE)
    assert redo['status'] == 'PENDING_CONFIRMATION'
    shop.confirm(redo)
    assert shop.stock()['Rice'][0] == 10


def test_two_devices_cannot_save_the_same_bill(shop, monkeypatch):
    first = shop.stage(RICE)
    monkeypatch.setattr(ledger, 'check_supplier_bill', lambda *a, **k: {'status': 'OK', 'waiting_candidate_id': None})
    second = shop.stage(RICE, tools=live_tools.LiveTools(shop.mid, 'phone', emit))
    assert first['candidate_id'] != second['candidate_id']
    shop.confirm(first)
    warning = ledger.get_candidate_record(shop.mid, second['candidate_id'])['stock_warnings'][0]
    assert (warning['code'], warning['blocked']) == ('DUPLICATE_BILL', True)
    with pytest.raises(ledger.rules.HeldForReviewError, match='already added'):
        ledger.confirm_and_commit(shop.mid, second['candidate_id'], confirmed_by=shop.mid,
                                  expected_snapshot_sha256=second['revision'])
    assert shop.stock()['Rice'][0] == 10


def test_draft_edits_change_remove_and_correct(shop):
    draft = shop.stage(RICE, SOAP)
    edited = shop.stage(dict(item_name='Rice', quantity=12), invoice_number=None, supplier_name=None)
    assert edited['candidate_id'] == draft['candidate_id']
    assert lines(edited) == {'Rice': (12, 'bags', 550), 'Soap': (48, 'pieces', 20)}
    removed = shop.stage(dict(item_name='Lux Soap', variant_label='Lux', quantity=0))
    assert lines(removed) == {'Rice': (12, 'bags', 550)}
    assert shop.stage(dict(item_name='Soap', quantity=0))['status'] == 'ITEM_NOT_IN_DRAFT'
    assert shop.stage(dict(item_name='Rice', quantity=0))['status'] == 'EMPTY_BILL'
    fixed = shop.stage(invoice_number='457')
    assert fixed['candidate_id'] == draft['candidate_id'] and fixed['candidate']['invoice_number'] == '457'
    assert lines(fixed) == {'Rice': (12, 'bags', 550)}


def test_new_connection_continues_the_waiting_draft_of_the_same_bill(shop):
    draft = shop.stage(RICE)
    again = shop.stage(RICE, tools=live_tools.LiveTools(shop.mid, 'after reload', emit))
    assert again['candidate_id'] == draft['candidate_id'] and lines(again) == {'Rice': (10, 'bags', 550)}


def test_another_bill_or_a_sale_never_joins_the_waiting_bill(shop):
    first = shop.stage(RICE, op='bill')
    second = shop.stage(dict(RICE, quantity=3), op='bill', invoice_number='452')
    assert second['candidate_id'] != first['candidate_id'] and lines(second) == {'Rice': (3, 'bags', 550)}
    sale = shop.stage(dict(item_name='Rice', quantity=1, unit='bags', unit_price=620, line_total=620), op='bill',
        transaction_type='sale', supplier_bill=False, supplier_name=None, invoice_number=None, transaction_date=None, buyer_name='Ramesh',
        total_amount=620, amount_paid=620, payments=[dict(method='cash', amount=620)], payment_status='paid')
    assert sale['candidate_id'] not in (first['candidate_id'], second['candidate_id'])
    assert len(sale['candidate']['items']) == 1 and not sale['candidate']['supplier_bill']
    bill = shop.stage(RICE, op='sale-op', invoice_number='453')
    shop.confirm(first), shop.confirm(second), shop.confirm(bill)
    assert shop.stock()['Rice'][0] == 23


def test_repeated_lines_are_added_and_free_lines_keep_the_paid_cost(shop):
    draft = shop.stage(RICE, dict(RICE, quantity=10, unit_cost=600), dict(RICE, quantity=1, unit_cost=0))
    assert lines(draft) == {'Rice': (21, 'bags', 575)}
    shop.confirm(draft)
    shop.confirm(shop.stage(dict(RICE, quantity=1, unit_cost=0), invoice_number='452'))
    assert shop.stock()['Rice'][:2] == (22, 575)


def test_printed_rate_never_becomes_a_selling_price_or_a_mismatch(shop):
    draft = shop.stage(dict(item_name='Rice', quantity=10, unit='bags', unit_price=550, line_total=5775),
                       total_amount=5775, tax_amount=275, buyer_name='My shop')
    assert draft['status'] == 'PENDING_CONFIRMATION' and lines(draft) == {'Rice': (10, 'bags', 550)}
    shop.confirm(draft)
    assert shop.stock()['Rice'] == (10, 550, 620, 'bags')


def test_own_bill_missing_number_and_future_date(shop):
    with shop.db.transaction(shop.mid) as conn:
        name = conn.execute('SELECT business_name FROM merchants WHERE id=%s', (shop.mid,)).fetchone()['business_name']
    assert shop.stage(RICE, supplier_name=name)['status'] == 'OWN_BILL'
    assert shop.stage(RICE, invoice_number='9', transaction_date='2099-01-01')['status'] == 'NEEDS_REVIEW'
    draft = shop.stage(RICE, op='no-number', invoice_number=None)
    assert draft['status'] == 'PENDING_CONFIRMATION' and 'cannot be detected' in draft['notice']
    shop.confirm(draft)
    # Without a number the next one cannot be matched, so it is drafted and the merchant decides.
    assert shop.stage(RICE, op='no-number', invoice_number=None)['candidate_id'] != draft['candidate_id']


def test_cancelled_bill_can_be_uploaded_again(shop):
    draft = shop.stage(RICE)
    get_confirmation_service().handle_confirmation(AuthenticatedMerchant(shop.mid), draft['candidate_id'], 'cancel', 'cancel',
                                                   expected_revision=draft['revision'])
    again = shop.stage(RICE)
    assert again['candidate_id'] != draft['candidate_id'] and again['status'] == 'PENDING_CONFIRMATION'


def test_negative_quantity_and_unclear_pack_are_refused(shop):
    assert shop.stage(dict(RICE, quantity=-2))['status'] in ('invalid', 'REJECTED')
    assert shop.stage(dict(SOAP, units_per_pack=None))['status'] == 'UNIT_MISMATCH'
    assert shop.stage(dict(SOAP, stock_unit=None))['status'] == 'UNIT_MISMATCH'
    assert shop.stock() == {'Rice': (0, 500, 620, 'bags')}
