"""Two customers can share a name. Credit and repayments reach the one the merchant chose."""
import asyncio
import json
from decimal import Decimal
from types import SimpleNamespace

import pytest

from app.api.v1 import dashboard_endpoints
from app.schemas.transaction import TransactionCandidate
from app.services import live_tools, postgres_ledger as ledger
from app.services.confirmation import AuthenticatedMerchant, ConfirmationError, configure_confirmation, get_confirmation_service
from app.services.customer_identity import CustomerClarification, normalize_phone
from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter
from tests.test_identity_postgres import account

ONE, TWO = '9876543210', '9123456780'


async def emit(event):
    pass


@pytest.fixture
def shop(account, monkeypatch):
    client, db, mid, _ = account
    ledger.create_inventory_item(mid, 'Rice', 'bags', 100, variant_label='Unbranded', reorder_level=0, db=db)
    with db.transaction(mid) as conn:
        conn.execute("UPDATE merchants SET stock_policy='WARN_ALLOW' WHERE id=%s", (mid,))
    configure_confirmation(PostgresLedgerAdapter(db))
    monkeypatch.setattr(ledger, 'get_db', lambda: db)
    tools = live_tools.LiveTools(mid, 'conversation', emit)

    def stage(name, op, credit=100, **facts):
        paid = 100 - credit
        body = {'transaction_type': 'sale', 'validation_status': 'ACCEPTED', 'buyer_name': name,
                'items': [dict(item_name='Rice', quantity=1, unit='bags', unit_price=100, line_total=100)],
                'total_amount': 100, 'amount_paid': paid, 'credit_amount': credit, 'raw_transcript': 'credit',
                'payments': [dict(method='cash', amount=paid)] if paid else [], **facts}
        return asyncio.run(tools._stage(json.dumps(body), SimpleNamespace(function_call_id=op, state={}), 'test', operation_id=op))

    def confirm(draft):
        assert draft.get('status') == 'PENDING_CONFIRMATION', draft
        return get_confirmation_service().handle_confirmation(AuthenticatedMerchant(mid), draft['candidate_id'], 'confirm',
            f"confirm-{draft['candidate_id']}", expected_revision=draft['revision'])

    def customers():
        return sorted((p['display_name'], (p['phone'] or '')[-4:], p['current_udhaar_balance']) for p in ledger.list_parties(mid))

    def repay(name, amount, op, **facts):
        body = {'transaction_type': 'payment_received', 'validation_status': 'ACCEPTED', 'buyer_name': name,
                'total_amount': amount, 'amount_paid': amount, 'payments': [dict(method='cash', amount=amount)], **facts}
        return asyncio.run(tools._stage(json.dumps(body), SimpleNamespace(function_call_id=op, state={}), 'test', operation_id=op))
    return SimpleNamespace(client=client, db=db, mid=mid, tools=tools, stage=stage, confirm=confirm, customers=customers, repay=repay)


def test_second_ravi_gets_a_separate_balance_and_repayments_reach_the_right_one(shop):
    first = shop.stage('Ravi', 'a', buyer_phone=ONE)
    assert 'phone number once' not in first['notice']
    shop.confirm(first)

    asked = shop.stage('ravi', 'b')
    assert asked['status'] == 'CUSTOMER_REQUIRED'
    assert [(c['phone_ending'], c['owes']) for c in asked['choices']] == [('3210', '100.00')]
    assert shop.stage('Ravi', 'b', new_customer=True)['status'] == 'CUSTOMER_PHONE_REQUIRED'
    shop.confirm(shop.stage('Ravi', 'b', new_customer=True, buyer_phone=TWO))
    assert shop.customers() == [('Ravi', '3210', 100), ('Ravi', '6780', 100)]

    # The number alone, or the chosen customer, is enough.
    shop.confirm(shop.stage(None, 'c', buyer_phone='+91 98765 43210'))
    second = next(c for c in shop.stage('Ravi', 'd')['choices'] if c['phone_ending'] == '6780')
    chosen = shop.stage('Ravi', 'd', customer_id=second['customer_id'])
    assert 'notice' not in chosen
    corrected = shop.stage(None, 'd', buyer_phone=ONE)
    assert corrected['candidate']['customer_id'] != second['customer_id']
    chosen = shop.stage(None, 'd', buyer_phone=TWO)
    assert chosen['candidate']['customer_id'] == second['customer_id']
    shop.confirm(chosen)
    assert shop.customers() == [('Ravi', '3210', 200), ('Ravi', '6780', 200)]

    assert shop.repay('Ravi', 50, 'e')['status'] == 'CUSTOMER_REQUIRED'
    shop.confirm(shop.repay('Ravi', 50, 'e', buyer_phone=TWO))
    assert shop.customers() == [('Ravi', '3210', 200), ('Ravi', '6780', 150)]


def test_existing_customer_without_a_number_keeps_the_balance_and_can_save_one(shop):
    first = shop.stage('Ravi', 'a')
    assert 'phone number once' in first['notice']
    shop.confirm(first)
    # A new number may be his or another Ravi's, so the merchant decides.
    asked = shop.stage('Ravi', 'b', buyer_phone=ONE)
    assert asked['status'] == 'CUSTOMER_REQUIRED'
    shop.confirm(shop.stage('Ravi', 'b', buyer_phone=ONE, customer_id=asked['choices'][0]['customer_id']))
    assert shop.customers() == [('Ravi', '3210', 200)]
    # A repayment needs no question while only one customer has the name.
    shop.confirm(shop.repay('Ravi', 200, 'c'))
    assert shop.customers() == [('Ravi', '3210', 0)]


def test_family_can_share_a_number_but_not_silently(shop):
    shop.confirm(shop.stage('Ravi', 'a', buyer_phone=ONE))
    asked = shop.stage('Sita', 'b', buyer_phone=ONE)
    assert asked['status'] == 'CUSTOMER_REQUIRED' and asked['choices'][0]['name'] == 'Ravi'
    shop.confirm(shop.stage('Sita', 'b', buyer_phone=ONE, new_customer=True))
    assert shop.customers() == [('Ravi', '3210', 100), ('Sita', '3210', 100)]
    assert shop.stage(None, 'c', buyer_phone=ONE)['status'] == 'CUSTOMER_REQUIRED'


def test_changing_the_name_or_payment_of_a_draft_asks_again(shop):
    shop.confirm(shop.stage('Ravi', 'a', buyer_phone=ONE))
    chosen = shop.stage('Ravi', 'b', buyer_phone=ONE)
    renamed = shop.stage('Kumar', 'b')
    assert renamed['candidate_id'] == chosen['candidate_id']
    assert (renamed['candidate']['customer_id'], renamed['candidate']['buyer_phone']) == (None, None)
    # A paid sale needs no question, and turning it into credit brings the question back.
    assert shop.stage('Ravi', 'c', credit=0)['status'] == 'PENDING_CONFIRMATION'
    assert shop.stage('Ravi', 'c', payments=[dict(method='cash', amount=60)], credit=40)['status'] == 'CUSTOMER_REQUIRED'


def test_paid_sale_for_a_shared_name_prints_the_name_and_touches_no_balance(shop):
    shop.confirm(shop.stage('Ravi', 'a', buyer_phone=ONE))
    shop.confirm(shop.stage('Ravi', 'b', buyer_phone=TWO, new_customer=True))
    before = shop.customers()
    shop.confirm(shop.stage('Ravi', 'c', credit=0))
    assert shop.customers() == before
    latest = ledger.list_transactions(shop.mid)[0]
    assert (latest['party_name'], latest['party_id']) == ('Ravi', None)


def test_a_draft_that_skipped_the_question_is_stopped_at_confirmation(shop):
    waiting = shop.stage('Ravi', 'a')
    shop.confirm(shop.stage('Ravi', 'b'))  # another device saves a Ravi first
    with pytest.raises(ConfirmationError):
        shop.confirm(waiting)
    assert shop.customers() == [('Ravi', '', 100)]
    # The review form sends the merchant's choice, and the same draft can then be saved.
    held = ledger.get_candidate_record(shop.mid, waiting['candidate_id'])
    assert held['posting_status'] == 'NEEDS_REVIEW'
    ravi = ledger.list_parties(shop.mid)[0]['party_id']
    row = get_confirmation_service().resolve_review(AuthenticatedMerchant(shop.mid), waiting['candidate_id'],
        TransactionCandidate.model_validate({**held['extracted_snapshot'], 'customer_id': ravi}), 'chosen', expected_revision=held['snapshot_sha256'])
    shop.confirm({'status': 'PENDING_CONFIRMATION', 'candidate_id': row.candidate_id, 'revision': row.revision})
    assert shop.customers() == [('Ravi', '', 200)]


def test_phone_is_checked_and_edited_without_moving_the_balance(shop):
    assert normalize_phone('०९८७६५ ४३२१०') == normalize_phone('+91-98765-43210') == '+919876543210'
    assert normalize_phone('9198765432') == '+919198765432'
    for bad in ('98765', '1234567890', 'call him'):
        with pytest.raises(CustomerClarification):
            normalize_phone(bad)
    assert shop.stage('Ravi', 'x', buyer_phone='98765')['status'] == 'PHONE_INVALID'
    shop.confirm(shop.stage('Ravi', 'a', buyer_phone=ONE))
    shop.confirm(shop.stage('Ravi', 'b', buyer_phone=TWO, new_customer=True))
    second = next(p for p in ledger.list_parties(shop.mid) if p['phone'].endswith('6780'))
    with pytest.raises(CustomerClarification, match='already has'):
        ledger.set_party_phone(shop.mid, second['party_id'], ONE)
    ledger.set_party_phone(shop.mid, second['party_id'], '9000000001')
    assert shop.customers() == [('Ravi', '0001', 100), ('Ravi', '3210', 100)]


def test_phone_route(shop):
    shop.client.app.include_router(dashboard_endpoints.router, prefix='/api/v1')
    shop.confirm(shop.stage('Ravi', 'a'))
    url = f"/api/v1/dashboard/parties/{ledger.list_parties(shop.mid)[0]['party_id']}/phone"
    assert shop.client.post(url, json={'phone': ONE}).json()['phone'] == '+919876543210'
    assert shop.client.post(url, json={'phone': '12'}).status_code == 422
    assert shop.client.post('/api/v1/dashboard/parties/00000000-0000-0000-0000-000000000000/phone', json={'phone': ONE}).status_code == 404
