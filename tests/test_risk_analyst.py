"""Risk alerts and credit pause against the opt-in disposable PostgreSQL DB; Carbon is stubbed."""
from datetime import datetime, timedelta
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import dashboard_endpoints
from app.core import security
from app.schemas.transaction import TransactionCandidate
from app.services import owner_approval, postgres_ledger as ledger, reversal, risk_analyst
from app.services.confirmation import configure_confirmation
from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter
from tests.auth_helpers import configure_demo, sign_in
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
    same = credit_sale().model_copy(update={'customer_id': ledger.list_parties(mid, db=db)[0]['party_id']})
    second = post(db, mid, same, 'two', approve=True)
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


def test_a_real_name_that_looks_like_a_label_is_not_replaced():
    reply = json.dumps({'summary': 'Customer 1 and Customer 2 owe money. Customer 9 is unknown.', 'alerts': []})
    client = SimpleNamespace(models=SimpleNamespace(generate_content=lambda **_: SimpleNamespace(text=reply)))
    alerts = [dict(id='a', customer='Ravi'), dict(id='b', customer='Walk-in Customer 1')]
    assert risk_analyst.explain(alerts, 'en', client=client)['summary'] == (
        'Ravi and Walk-in Customer 1 owe money. Customer 9 is unknown.')


def test_below_cost_price_cost_and_loss_agree_across_sales():
    def sale(sale_id, price, discount=0):
        return [dict(id=sale_id, item_description='Lamp', variant_id='v', quantity=Decimal(1), unit_price=Decimal(price),
                     unit_cost=Decimal(500), subtotal=Decimal(price), discount_amount=Decimal(discount))]

    [alert] = risk_analyst._below_cost_alerts([sale('one', 300), sale('two', 490)])
    assert (alert['price'], alert['cost'], alert['loss'], alert['count']) == (395, 500, 210, 2)
    [free] = risk_analyst._below_cost_alerts([sale('three', 600, discount=650)])
    assert (free['price'], free['loss']) == (0, 500)


def test_risk_alert_routes(monkeypatch):
    configure_demo(monkeypatch, 'shop')
    app = FastAPI()
    security.install_security(app)
    app.include_router(security.router, prefix='/api/v1')
    app.include_router(dashboard_endpoints.router, prefix='/api/v1')
    client = TestClient(app)
    url = '/api/v1/dashboard/risk-alerts'
    assert client.get(url).status_code == 401
    sign_in(client)
    rows = [dict(id='credit-a', kind='OVER_LIMIT', customer='Ravi', balance=Decimal('10.50'), limit=Decimal(5))]
    monkeypatch.setattr(risk_analyst, 'risk_alerts', lambda merchant_id: rows)
    monkeypatch.setattr(risk_analyst, 'explain', lambda alerts, language: {'language': language, 'count': len(alerts)})
    assert client.get(url).json()[0]['balance'] == 10.5
    assert client.post(f'{url}/explain', json={'language': 'te'}).json() == {'language': 'te', 'count': 1}
    assert client.post(f'{url}/explain', json={'language': 'fr'}).status_code == 422
    csrf = client.headers.pop('X-CSRF-Token')
    assert client.post(f'{url}/explain', json={'language': 'te'}).status_code == 403
    client.headers['X-CSRF-Token'] = csrf

    def unavailable(alerts, language):
        raise RuntimeError('Carbon is down')

    monkeypatch.setattr(risk_analyst, 'explain', unavailable)
    assert client.post(f'{url}/explain', json={'language': 'en'}).status_code == 503
    rows.clear()
    assert client.post(f'{url}/explain', json={'language': 'en'}).json()['alerts'] == {}


def test_explain_sends_the_request_through_its_own_client(monkeypatch):
    """A stubbed client hid a closed connection once, so this uses the real one against a local server."""
    class Carbon(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers['Content-Length']))
            text = json.dumps({'summary': 'Customer 1 is over.', 'alerts': [
                {'id': '1', 'risk': 'high', 'explanation': 'Over the limit.', 'action': 'Collect first.'}]})
            body = json.dumps({'candidates': [{'content': {'role': 'model', 'parts': [{'text': text}]}}]}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = HTTPServer(('127.0.0.1', 0), Carbon)
    Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv('ANALYST_API_KEY', 'test-key')
    monkeypatch.setenv('GOOGLE_GEMINI_BASE_URL', f'http://127.0.0.1:{server.server_port}')
    monkeypatch.setenv('NO_PROXY', '127.0.0.1')
    try:
        brief = risk_analyst.explain([{'id': 'credit-1', 'kind': 'OVER_LIMIT', 'customer': 'Sudhakar'}], 'en')
    finally:
        server.shutdown()
        server.server_close()
    assert brief['summary'] == 'Sudhakar is over.'
    assert brief['alerts']['credit-1']['action'] == 'Collect first.'
