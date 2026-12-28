"""Risk alerts and credit pause against the opt-in disposable PostgreSQL DB; Carbon is stubbed."""
from datetime import datetime, timedelta
import json
from types import SimpleNamespace

import pytest

from app.api.v1 import dashboard_endpoints
from app.schemas.transaction import TransactionCandidate
from app.services import owner_approval, postgres_ledger as ledger, reversal, risk_analyst
from app.services.confirmation import configure_confirmation
from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter
from tests.test_identity_postgres import account


def credit_sale(total=60000, paid=1000, buyer='Ravi', item='Cotton Shirt'):
    return TransactionCandidate(transaction_type='sale', validation_status='ACCEPTED', buyer_name=buyer,
        items=[dict(item_name=item, variant_label='Unbranded', quantity=1, unit='pieces', unit_price=total, line_total=total)],
        total_amount=total, amount_paid=paid, credit_amount=total - paid,
        payments=[dict(method='cash', amount=paid)], payment_status='partial' if paid < total else 'paid')


def stage(db, mid, candidate, source):
    staged = ledger.stage_candidate(mid, source, candidate, source_channel='DASHBOARD', db=db)
    record = ledger.get_candidate_record(mid, staged.candidate_id, db=db)
    assert record['posting_status'] == 'PENDING_CONFIRMATION', record
    return staged.candidate_id, record['snapshot_sha256']


def commit(db, mid, cid, revision, source):
    return ledger.confirm_and_commit(mid, cid, confirmed_by=mid, confirmation_request_id=f'dashboard:{source}',
        expected_snapshot_sha256=revision, db=db)


def post(db, mid, candidate, source, approve=False):
    cid, revision = stage(db, mid, candidate, source)
    if approve:
        check = owner_approval.check(mid, cid, revision, db=db)
        owner_approval.check(mid, cid, revision, approve=True, expected_policy_digest=check['policy_digest'], db=db)
    return commit(db, mid, cid, revision, source)


def test_new_customer_over_daily_limit_needs_approval(account):
    _, db, mid, _ = account
    ledger.set_credit_limits(mid, 50000, None, db=db)
    cid, revision = stage(db, mid, credit_sale(), 'big')
    with pytest.raises(ledger.rules.NotAuthorizedError, match='DAILY_CREDIT_LIMIT'):
        commit(db, mid, cid, revision, 'big')
    check = owner_approval.check(mid, cid, revision, db=db)
    assert check['status'] == 'REQUIRES_OWNER_APPROVAL'
    owner_approval.check(mid, cid, revision, approve=True, expected_policy_digest=check['policy_digest'], db=db)
    assert commit(db, mid, cid, revision, 'big').txn_id


def test_over_limit_draft_can_be_cancelled_from_the_dashboard(account):
    client, db, mid, _ = account
    client.app.include_router(dashboard_endpoints.router, prefix='/api/v1')
    configure_confirmation(PostgresLedgerAdapter(db))
    ledger.set_credit_limits(mid, 50000, None, db=db)
    cid, revision = stage(db, mid, credit_sale(), 'unwanted')

    def cancel(sent_revision):
        return client.post('/api/v1/dashboard/candidates/cancel', json={
            'candidate_id': cid, 'revision': sent_revision, 'source_event_id': 'dashboard:cancel'})

    assert cancel('stale').status_code == 409
    response = cancel(revision)
    assert response.status_code == 200, response.text
    assert response.json() == {'posting_status': 'CANCELLED'}
    assert ledger.get_candidate_record(mid, cid, db=db)['posting_status'] == 'CANCELLED'
    with pytest.raises(ledger.rules.InvalidStateError):
        owner_approval.check(mid, cid, revision, db=db)


def test_credit_is_not_paused_without_limits_or_below_them(account):
    _, db, mid, _ = account
    assert post(db, mid, credit_sale(total=900000), 'no-limit').txn_id
    assert risk_analyst.risk_alerts(mid, db=db) == []
    ledger.set_credit_limits(mid, 1000000, 5000000, db=db)
    assert post(db, mid, credit_sale(total=5000, buyer='Sita'), 'small').txn_id


def test_daily_and_monthly_limits_count_each_customers_new_credit(account):
    _, db, mid, _ = account
    day = datetime.now(ledger.rules.IST).date()
    post(db, mid, credit_sale(total=31000, buyer='Sita'), 'other-customer')
    first = post(db, mid, credit_sale(total=31000), 'first')

    def reasons(source):
        cid, revision = stage(db, mid, credit_sale(total=26000), source)
        return [r.split(':')[0] for r in owner_approval.check(mid, cid, revision, db=db)['reasons']]

    # 30,000 already given + 25,000 in the new sale. Only Ravi's own credit counts.
    ledger.set_credit_limits(mid, 55000, 55000, db=db)
    assert reasons('at-limit') == []
    ledger.set_credit_limits(mid, 54999, 60000, db=db)
    assert reasons('daily') == ['DAILY_CREDIT_LIMIT']
    ledger.set_credit_limits(mid, None, 54999, db=db)
    assert reasons('monthly') == ['MONTHLY_CREDIT_LIMIT']
    ledger.set_credit_limits(mid, 29999, 35000, db=db)
    alerts = [a for a in risk_analyst.risk_alerts(mid, db=db) if a['customer'] == 'Ravi']
    assert [(a['kind'], a['period'], a['credit_given']) for a in alerts] == [
        ('OVER_LIMIT', 'DAILY', 30000), ('NEAR_LIMIT', 'MONTHLY', 30000)]
    # The daily total starts again the next day, and an undone sale no longer counts.
    with db.transaction(mid) as conn:
        given = ledger.credit_given(conn, mid, day + timedelta(days=1))
        assert all(row['DAILY'] == 0 for row in given.values())
    ledger.set_credit_limits(mid, 54999, 54999, db=db)
    preview = reversal.stage(mid, first.txn_id, 'undo-first', db=db)
    reversal.confirm(mid, preview['candidate_id'], preview['revision'], 'undo-first', db=db)
    assert reasons('after-undo') == []


def test_owner_sets_and_clears_credit_limits(account):
    client, db, mid, _ = account
    client.app.include_router(dashboard_endpoints.router, prefix='/api/v1')
    url = '/api/v1/dashboard/credit-limits'
    assert client.get(url).json() == {'daily': None, 'monthly': None}
    assert client.post(url, json={'daily': '20000.50', 'monthly': None}).status_code == 200
    assert client.get(url).json() == {'daily': 20000.5, 'monthly': None}
    for bad in ({'daily': -1, 'monthly': None}, {'daily': 'abc', 'monthly': None}, {'daily': 1}):
        assert client.post(url, json=bad).status_code == 422
    assert client.post(url, json={'daily': None, 'monthly': None}).json() == {'daily': None, 'monthly': None}


def test_over_limit_below_cost_and_duplicate_alerts(account):
    client, db, mid, _ = account
    ledger.set_credit_limits(mid, 50000, None, db=db)
    post(db, mid, credit_sale(), 'one', approve=True)
    with db.transaction(mid) as conn:
        conn.execute('UPDATE product_variants SET unit_cost=70000 WHERE merchant_id=%s', (mid,))
    second = post(db, mid, credit_sale(), 'two', approve=True)
    alerts = {a['kind']: a for a in risk_analyst.risk_alerts(mid, db=db)}
    assert set(alerts) == {'OVER_LIMIT', 'BELOW_COST', 'POSSIBLE_DUPLICATE'}
    assert alerts['OVER_LIMIT']['credit_given'] == 118000
    assert alerts['BELOW_COST']['loss'] == 20000 and alerts['BELOW_COST']['count'] == 2
    # An undone sale is neither a duplicate nor a loss.
    preview = reversal.stage(mid, second.txn_id, 'undo', db=db)
    reversal.confirm(mid, preview['candidate_id'], preview['revision'], 'undo', db=db)
    alerts = {a['kind']: a for a in risk_analyst.risk_alerts(mid, db=db)}
    assert 'POSSIBLE_DUPLICATE' not in alerts and alerts['BELOW_COST']['count'] == 1


def test_explanation_hides_customer_names_and_restores_them():
    seen = {}

    def generate_content(**kwargs):
        seen.update(kwargs)
        return SimpleNamespace(text=json.dumps({'summary': 'Customer 1 and Customer 2 owe money.', 'alerts': [
            {'id': '1', 'risk': 'high', 'explanation': 'Customer 1 is over the limit.', 'action': 'Call Customer 1.'},
            {'id': '99', 'risk': 'low', 'explanation': 'invented', 'action': 'invented'}]}))

    alerts = [dict(id='credit-a', kind='OVER_LIMIT', customer='Ravi', balance=1, limit=0),
              dict(id='credit-b', kind='OVER_LIMIT', customer='Sita', balance=1, limit=0)]
    result = risk_analyst.explain(alerts, 'en', client=SimpleNamespace(models=SimpleNamespace(generate_content=generate_content)))
    assert 'Ravi' not in seen['contents'] and 'credit-a' not in seen['contents']
    assert seen['model'] == 'gemini-4-carbon'
    assert result['summary'] == 'Ravi and Sita owe money.'
    assert result['alerts'] == {'credit-a': {'risk': 'high', 'explanation': 'Ravi is over the limit.', 'action': 'Call Ravi.'}}
