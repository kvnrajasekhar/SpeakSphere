"""Inventory contracts exercised with the restricted-role PostgreSQL fixture."""
from uuid import uuid4
import asyncio
import json
from types import SimpleNamespace
from decimal import Decimal
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from tests.test_identity_postgres import account
from app.schemas.inventory import InventoryEdit
from app.schemas.transaction import TransactionCandidate, LineItem
from app.services import postgres_ledger as ledger
from app.services.catalog_resolution import CatalogClarification, product_key
from app.services.inventory_edit import update_inventory_item


def add_stock(db, mid, label='Brand A', quantity=10, price=50, cost=20, reorder=3):
    item = ledger.create_inventory_item(mid, 'Lip Balms', 'pieces', price, variant_label=label,
                                       unit_cost=cost, reorder_level=reorder, db=db)
    candidate = TransactionCandidate(transaction_type='stock_added', validation_status='ACCEPTED',
        items=[LineItem(item_name='Lip Balms', variant_id=item['variant_id'], quantity=quantity, unit='pieces')])
    staged = ledger.stage_candidate(mid, str(uuid4()), candidate, source_channel='DASHBOARD', db=db)
    row = ledger.get_candidate_record(mid, staged.candidate_id, db=db)
    assert row['posting_status'] == 'PENDING_CONFIRMATION', row['extracted_snapshot']
    ledger.confirm_and_commit(mid, staged.candidate_id, confirmed_by=mid,
        expected_snapshot_sha256=row['snapshot_sha256'], db=db)
    return next(i for i in ledger.get_inventory(mid, db=db) if i.variant_id == item['variant_id'])


def test_plural_brands_and_typo_suggestions_do_not_create_duplicates(account):
    _, db, mid, _ = account
    items = [add_stock(db, mid, label=label) for label in ['Brand A', 'Brand B', 'Unbranded']]
    assert len(ledger.get_inventory(mid, db=db)) == 3
    for name, status in [('lip balm', 'VARIANT_REQUIRED'), ('lip blam', 'ITEM_MATCH_REQUIRED')]:
        with pytest.raises(CatalogClarification) as caught:
            ledger.catalog_preflight(mid, TransactionCandidate(transaction_type='sale',
                items=[LineItem(item_name=name, quantity=1, unit_price=50)]), db=db)
        assert caught.value.status == status
        assert len(caught.value.choices) == 3
    bound, _ = ledger.catalog_preflight(mid, TransactionCandidate(transaction_type='sale',
        items=[LineItem(item_name='lip balm', variant_label='Brand B', quantity=1)]), db=db)
    assert bound.items[0].variant_id == items[1].variant_id
    assert bound.items[0].unit_price == 50
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM products').fetchone()['n'] == 1


def test_new_inventory_price_is_required_and_cost_is_separate(account):
    _, db, mid, _ = account
    candidate = TransactionCandidate(transaction_type='stock_added',
        items=[LineItem(item_name='Lip Balm', quantity=2, unit='pieces', unit_cost=10)])
    with pytest.raises(CatalogClarification, match='default selling price'):
        ledger.catalog_preflight(mid, candidate, db=db)
    row = add_stock(db, mid, price=90, cost=25)
    assert row.default_unit_price == 90 and row.unit_cost == 25


def test_atomic_full_inventory_edit_and_audited_decrease_replay(account):
    _, db, mid, _ = account
    item = add_stock(db, mid)
    edit = InventoryEdit(revision=item.revision, request_id='edit-once', item_name='Lip Balm',
        variant_label='Brand Alpha', default_unit_price=75, unit_cost=22, reorder_level=2, current_stock=2)
    updated = update_inventory_item(mid, item.variant_id, edit, db=db)
    assert updated.item_name == 'Lip Balm' and updated.variant_label == 'Brand Alpha'
    assert (updated.default_unit_price, updated.unit_cost, updated.current_stock) == (75, 22, 2)
    assert updated.below_reorder_level and updated.reorder_level == 2
    assert update_inventory_item(mid, item.variant_id, edit, db=db) == updated
    with pytest.raises(ledger.rules.IdempotencyConflictError):
        update_inventory_item(mid, item.variant_id, edit.model_copy(update={'current_stock': 1}), db=db)
    with pytest.raises(ledger.rules.StaleConfirmationError):
        update_inventory_item(mid, item.variant_id, edit.model_copy(update={'request_id': 'stale'}), db=db)
    with db.transaction(mid) as conn:
        movements = conn.execute("SELECT quantity_delta FROM inventory_movements WHERE movement_type='ADJUSTMENT'").fetchall()
        assert [r['quantity_delta'] for r in movements] == [Decimal('-8')]
        assert conn.execute('SELECT count(*) AS n FROM invoices').fetchone()['n'] == 0


def test_stock_preflight_warn_allow_block_and_exact_reorder(account):
    _, db, mid, _ = account
    item = add_stock(db, mid, quantity=4, reorder=2)
    candidate = TransactionCandidate(transaction_type='sale',
        items=[LineItem(item_name='Lip Balm', variant_id=item.variant_id, quantity=6)])
    with db.transaction(mid) as conn:
        conn.execute("UPDATE merchants SET stock_policy='WARN_ALLOW' WHERE id=%s", (mid,))
    _, warnings = ledger.catalog_preflight(mid, candidate, db=db)
    assert len(warnings) == 1
    assert (warnings[0]['available'], warnings[0]['requested'], warnings[0]['shortfall']) == (4, 6, 2)
    assert warnings[0]['blocked'] is False
    with db.transaction(mid) as conn:
        conn.execute("UPDATE merchants SET stock_policy='BLOCK_NEGATIVE' WHERE id=%s", (mid,))
    assert ledger.catalog_preflight(mid, candidate, db=db)[1][0]['blocked'] is True
    candidate.items[0].quantity = 2
    warning = ledger.catalog_preflight(mid, candidate, db=db)[1][0]
    assert warning['code'] == 'REORDER_LEVEL' and warning['projected'] == 2


def test_inventory_api_edit_ownership_and_unknown_fields(account):
    client, db, mid, _ = account
    from app.api.v1.dashboard_endpoints import router
    from app.core.security import install_security
    item = add_stock(db, mid)
    app = FastAPI()
    install_security(app)
    app.include_router(router, prefix='/api/v1')
    api = TestClient(app)
    api.cookies.update(client.cookies)
    payload = {'revision': item.revision, 'request_id': 'api-edit', 'default_unit_price': 123}
    url = f'/api/v1/dashboard/inventory/{item.variant_id}'
    preflight = api.options(url, headers={'Origin': 'http://testserver', 'Access-Control-Request-Method': 'PATCH',
                                          'Access-Control-Request-Headers': 'X-CSRF-Token,Content-Type'})
    assert preflight.status_code == 200
    assert 'PATCH' in preflight.headers['access-control-allow-methods']
    assert api.patch(url, json=payload).status_code == 403
    api.headers.update(client.headers)
    assert api.patch(url, json={**payload, 'typo_price': 42}).status_code == 422
    response = api.patch(url, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()['default_unit_price'] == 123
    inline_edit = {'revision': response.json()['revision'], 'request_id': 'inline-new-brand',
                   'item_name': 'Acme Lip Balm', 'variant_label': item.variant_label}
    proposed = api.patch(url, json=inline_edit)
    assert proposed.status_code == 422, proposed.text
    assert proposed.json()['detail']['code'] == 'INLINE_BRAND_CONFIRMATION_REQUIRED'
    choice = proposed.json()['detail']['choices'][0]
    assert choice['variant_label'] == 'Acme'
    saved = api.patch(url, json={**inline_edit, 'item_name': choice['item_name'], 'variant_label': choice['variant_label']})
    assert saved.status_code == 200, saved.text
    assert saved.json()['variant_label'] == 'Acme'
    assert saved.json()['item_name'] == item.item_name
    assert api.patch(url, json={**payload, 'request_id': 'stale'}).status_code == 409
    other = str(uuid4())
    with db.transaction(other) as conn:
        conn.execute("INSERT INTO merchants(id,google_sub,business_name,is_approved) VALUES(%s,%s,'Other shop',true)",
                     (other, 'sub-' + other))
    with pytest.raises(ledger.rules.InventoryNotFoundError):
        update_inventory_item(other, item.variant_id, InventoryEdit(**payload), db=db)


def test_live_tool_reports_typed_choices_and_missing_price(account, monkeypatch):
    _, db, mid, _ = account
    from app.services.live_tools import LiveTools
    monkeypatch.setattr(ledger, 'get_db', lambda: db)
    add_stock(db, mid, label='Brand A')
    add_stock(db, mid, label='Brand B')
    async def emit(event): pass
    tools = LiveTools(mid, 'conversation', emit)
    result = asyncio.run(tools.resolve_or_stage_item(json.dumps({'transaction_type': 'sale',
        'items': [{'item_name': 'Lip Balm', 'quantity': 1}]}), SimpleNamespace(function_call_id='call', state={})))
    assert result['status'] == 'VARIANT_REQUIRED' and len(result['choices']) == 2
    result = asyncio.run(tools.resolve_or_stage_item(json.dumps({'transaction_type': 'stock_added',
        'items': [{'item_name': 'Pens', 'quantity': 2, 'unit': 'pieces'}]}), SimpleNamespace(function_call_id='call2', state={})))
    assert result['status'] == 'ITEM_DETAILS_REQUIRED'


def test_product_key_conservative_plural():
    assert product_key('Lip Balms') == product_key('lip balm')
    assert product_key('Glass') != product_key('Glas')


def test_inline_brand_in_manual_creation_sale_and_edit(account):
    _, db, mid, _ = account
    first = ledger.create_inventory_item(mid, 'Nivea Lip Balms', 'pieces', 50,
                                         variant_label='Nivea', db=db)
    stored = ledger.get_inventory(mid, db=db)[0]
    assert stored.item_name == 'Lip Balms' and stored.variant_label == 'Nivea'
    assert stored.variant_id == first['variant_id']
    for name in ['Nivea lip balm', 'Lip Balms Nivea', 'lip balm (Nivea)']:
        bound, _ = ledger.catalog_preflight(mid, TransactionCandidate(transaction_type='sale',
            items=[LineItem(item_name=name, quantity=1)]), db=db)
        assert bound.items[0].variant_id == first['variant_id']
        assert bound.items[0].item_name == 'Lip Balms'
    with pytest.raises(CatalogClarification) as typo:
        ledger.catalog_preflight(mid, TransactionCandidate(transaction_type='sale',
            items=[LineItem(item_name='Nive lip balm', quantity=1)]), db=db)
    assert typo.value.status == 'ITEM_MATCH_REQUIRED'
    candidate = TransactionCandidate(transaction_type='stock_added', items=[LineItem(
        item_name='Acme Lip Balm', quantity=3, unit='pieces', default_unit_price=70)])
    with pytest.raises(CatalogClarification) as caught:
        ledger.catalog_preflight(mid, candidate, db=db)
    assert caught.value.status == 'INLINE_BRAND_CONFIRMATION_REQUIRED'
    assert caught.value.choices[0]['variant_label'] == 'Acme'
    assert len(ledger.get_inventory(mid, db=db)) == 1
    second = ledger.create_inventory_item(mid, 'Acme Lip Balm', 'pieces', 70, variant_label='Acme', db=db)
    assert second['product_id'] == first['product_id']
    edit = InventoryEdit(revision=stored.revision, request_id='inline-edit',
                          item_name='Nivea Lip Balm', variant_label='Nivea', default_unit_price=55)
    updated = update_inventory_item(mid, stored.variant_id, edit, db=db)
    assert updated.item_name == 'Lip Balm' and updated.variant_label == 'Nivea'
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM products').fetchone()['n'] == 1


def test_manual_api_inline_brand_confirmation_and_separate_prices(account, monkeypatch):
    client, db, mid, _ = account
    from app.api.v1.dashboard_endpoints import router
    from app.core.security import install_security
    from app.services import confirmation
    from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter
    monkeypatch.setattr(confirmation, '_service', confirmation.ConfirmationService(PostgresLedgerAdapter(db)))
    app = FastAPI()
    install_security(app)
    app.include_router(router, prefix='/api/v1')
    api = TestClient(app)
    api.cookies.update(client.cookies)
    api.headers.update(client.headers)
    payload = dict(item_name='Nivea Lip Balms', variant_label='Nivea', unit='pieces', quantity=5,
                   default_unit_price=50, unit_cost=20, reorder_level=2, request_id='manual-nivea')
    url = '/api/v1/dashboard/inventory/adjust'
    response = api.post(url, json=payload)
    assert response.status_code == 200, response.text
    item = ledger.get_inventory(mid, db=db)[0]
    assert (item.item_name, item.variant_label, item.default_unit_price, item.unit_cost, item.current_stock) == ('Lip Balms', 'Nivea', 50, 20, 5)
    assert api.post(url, json=payload).status_code == 200
    assert ledger.get_inventory(mid, db=db)[0].current_stock == 5
    ambiguous = {**payload, 'item_name': 'Acme Lip Balm', 'variant_label': '', 'default_unit_price': 70, 'request_id': 'manual-acme'}
    response = api.post(url, json=ambiguous)
    assert response.status_code == 422, response.text
    assert response.json()['detail']['code'] == 'INLINE_BRAND_CONFIRMATION_REQUIRED'
    assert response.json()['detail']['choices'][0]['variant_label'] == 'Acme'
    confirmed = {**ambiguous, 'item_name': 'Lip Balm', 'variant_label': 'Acme'}
    response = api.post(url, json=confirmed)
    assert response.status_code == 200, response.text
    rows = ledger.get_inventory(mid, db=db)
    assert len(rows) == 2 and len({r.sku_id for r in rows}) == 1


def test_sale_lookup_infers_catalog_unit_without_inventing_pieces(account):
    _, db, mid, _ = account
    ledger.create_inventory_item(mid, 'Rice', 'kg', 60, variant_label='Unbranded', db=db)
    candidate = TransactionCandidate(transaction_type='sale', items=[LineItem(item_name='Rice', quantity=2)])
    assert ledger.missing_sale_items(mid, candidate, db=db) == []
    bound, _ = ledger.catalog_preflight(mid, candidate, db=db)
    assert bound.items[0].unit == 'kg'
    unknown = TransactionCandidate(transaction_type='sale', items=[LineItem(item_name='Coffee', quantity=1)])
    assert ledger.missing_sale_items(mid, unknown, db=db) == ['Coffee']
