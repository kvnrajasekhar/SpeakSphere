"""Backend catalog acceptance checks against the opt-in disposable PostgreSQL DB."""
from decimal import Decimal
from uuid import uuid4
import pytest
from tests.test_identity_postgres import account
from app.services import postgres_ledger as ledger
from app.schemas.transaction import TransactionCandidate, LineItem
from app.services.catalog_resolution import choose_variant


def sale(price=460, quantity=2):
    return TransactionCandidate(transaction_type='sale', validation_status='ACCEPTED',
        items=[dict(item_name='Cotton Shirt', variant_label='Unbranded', quantity=quantity, unit='pieces', unit_price=price, line_total=price*quantity)],
        total_amount=price*quantity, amount_paid=price*quantity, credit_amount=0,
        payments=[dict(method='cash',amount=price*quantity)], payment_status='paid')


def post(db, mid, candidate, source):
    staged = ledger.stage_candidate(mid, source, candidate, source_channel='DASHBOARD', db=db)
    record = ledger.get_candidate_record(mid, staged.candidate_id, db=db)
    assert record['posting_status'] == 'PENDING_CONFIRMATION', record
    return ledger.confirm_and_commit(mid, staged.candidate_id, confirmed_by=mid,
        confirmation_request_id=f'dashboard:{source}', expected_snapshot_sha256=record['snapshot_sha256'], db=db)


def test_blank_start_sale_and_restock_same_variant(account):
    _, db, mid, _ = account
    with db.transaction(mid) as conn:
        conn.execute("UPDATE merchants SET stock_policy='WARN_ALLOW' WHERE id=%s", (mid,))
    staged = ledger.stage_candidate(mid,'blank-sale',sale(),source_channel='DASHBOARD',db=db)
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM products').fetchone()['n'] == 0
    record = ledger.get_candidate_record(mid,staged.candidate_id,db=db)
    result = ledger.confirm_and_commit(mid,staged.candidate_id,confirmed_by=mid,
        confirmation_request_id='dashboard:blank',expected_snapshot_sha256=record['snapshot_sha256'],db=db)
    post(db,mid,TransactionCandidate(transaction_type='stock_added',validation_status='ACCEPTED',
        items=[dict(item_name='Cotton Shirt',quantity=5,unit='pieces')]),'restock')
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM product_variants').fetchone()['n'] == 1
        assert conn.execute('SELECT quantity_on_hand FROM variant_inventory_balances').fetchone()['quantity_on_hand'] == 3
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n'] == 2
    replay = ledger.confirm_and_commit(mid,staged.candidate_id,confirmed_by=mid,
        confirmation_request_id='dashboard:blank',expected_snapshot_sha256=record['snapshot_sha256'],db=db)
    assert replay.txn_id == result.txn_id


def test_new_inventory_item_then_negative_sale_leaves_staging(account):
    _, db, mid, _ = account
    candidate = sale()
    assert ledger.missing_sale_items(mid, candidate, db=db) == ['Cotton Shirt']
    item = ledger.create_inventory_item(mid, 'Cotton Shirt', 'pieces', 460, variant_label='Unbranded', db=db)
    assert ledger.create_inventory_item(mid, 'Cotton Shirt', 'pieces', 460, variant_label='Unbranded', db=db) == item
    assert ledger.missing_sale_items(mid, candidate, db=db) == []
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n'] == 0
        assert conn.execute('SELECT count(*) AS n FROM products').fetchone()['n'] == 1
        assert conn.execute('SELECT quantity_on_hand FROM inventory_balances').fetchone()['quantity_on_hand'] == 0
        conn.execute("UPDATE merchants SET stock_policy='WARN_ALLOW' WHERE id=%s", (mid,))
    staged = ledger.stage_candidate(mid, 'new-item-sale', candidate, source_channel='DASHBOARD', db=db)
    record = ledger.get_candidate_record(mid, staged.candidate_id, db=db)
    from concurrent.futures import ThreadPoolExecutor
    def confirm(request):
        return ledger.confirm_and_commit(mid, staged.candidate_id, confirmed_by=mid,
            confirmation_request_id=request, expected_snapshot_sha256=record['snapshot_sha256'], db=db)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(confirm, ['approve-1', 'approve-2']))
    assert results[0].txn_id == results[1].txn_id
    assert ledger.list_candidates(mid, db=db) == []
    assert ledger.get_candidate_record(mid, staged.candidate_id, db=db)['posting_status'] == 'POSTED'
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT quantity_on_hand FROM inventory_balances').fetchone()['quantity_on_hand'] == -2
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n'] == 1
        previews = conn.execute('SELECT payload FROM projection_outbox ORDER BY sequence').fetchall()
        assert previews[-1]['payload']['status'] == 'COMMITTED'


def test_variant_price_discount_and_tenant_scope(account):
    _,db,mid,_=account
    product=str(uuid4())
    with db.transaction(mid) as conn:
        conn.execute("UPDATE merchants SET stock_policy='WARN_ALLOW' WHERE id=%s",(mid,))
        conn.execute("INSERT INTO products(id,merchant_id,sku_code,product_name,unit,default_unit_price) VALUES(%s,%s,'SHIRT','Cotton Shirt','pieces',500)",(product,mid))
        conn.execute("INSERT INTO product_variants(merchant_id,product_id,variant_code,label,unit,default_unit_price) VALUES(%s,%s,'HEAVY','Heavy cotton','pieces',850)",(mid,product))
    result=post(db,mid,sale(),'discount')
    with db.transaction(mid) as conn:
        row=conn.execute('SELECT * FROM transactions WHERE id=%s',(result.txn_id,)).fetchone()
        assert row['subtotal']==1000 and row['discount_amount']==80 and row['total_amount']==920
        assert conn.execute('SELECT count(*) AS n FROM product_variants').fetchone()['n']==2
        variant=conn.execute("SELECT variant_id FROM transaction_items WHERE transaction_id=%s",(result.txn_id,)).fetchone()['variant_id']
        assert conn.execute('SELECT default_unit_price FROM product_variants WHERE id=%s',(variant,)).fetchone()['default_unit_price']==500
    with db.transaction(str(uuid4())) as conn:
        assert conn.execute('SELECT * FROM product_variants WHERE id=%s',(variant,)).fetchone() is None


def test_no_opening_stock_block_policy_rolls_back_catalog(account):
    _,db,mid,_=account
    with db.transaction(mid) as conn:
        conn.execute("UPDATE merchants SET stock_policy='BLOCK_NEGATIVE' WHERE id=%s", (mid,))
    staged=ledger.stage_candidate(mid,'blocked',sale(),source_channel='DASHBOARD',db=db)
    record=ledger.get_candidate_record(mid,staged.candidate_id,db=db)
    with pytest.raises(ledger.rules.HeldForReviewError):
        ledger.confirm_and_commit(mid,staged.candidate_id,confirmed_by=mid,
            expected_snapshot_sha256=record['snapshot_sha256'],db=db)
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM products').fetchone()['n']==0
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n']==0


def test_price_ambiguity_is_not_arbitrary():
    variants=[{'id':str(uuid4()),'label':str(price),'aliases':[], 'unit':'pieces',
        'default_unit_price':Decimal(price)} for price in ['500','550']]
    with pytest.raises(ledger.rules._Hold,match='Which brand/type'):
        choose_variant(variants,LineItem(item_name='Shirt',unit_price=450,unit='pieces'),'sale')


def test_bind_catalog_derives_unit_price_from_line_total_before_catalog_default(monkeypatch):
    from app.services.catalog_resolution import bind_catalog
    from app.schemas.transaction import TransactionCandidate

    monkeypatch.setattr(
        'app.services.catalog_resolution.resolve_item',
        lambda conn, mid, item, kind: {
            'product_name': 'Soap',
            'variant_id': '00000000-0000-0000-0000-000000000010',
            'label': 'Dove',
            'unit': 'pieces',
            'default_unit_price': Decimal('50.00'),
        },
    )
    cand = TransactionCandidate(
        schema_version='1.1',
        transaction_type='sale',
        buyer_name='Raju',
        items=[LineItem(item_name='Soap', quantity=2, unit='pieces', unit_price=None, line_total=90)],
        total_amount=90,
        amount_paid=90,
        payment_status='paid',
    )
    bound = bind_catalog(None, 'm1', cand)
    assert bound.items[0].billed_unit_price == 45.0
    assert bound.items[0].line_total == 100.0
    assert bound.discount_amount == 10.0


def test_stock_warnings_turns_item_edit_required_into_warning(monkeypatch):
    from app.services.catalog_resolution import CatalogClarification
    from app.services.postgres_ledger import stock_warnings
    from app.schemas.transaction import TransactionCandidate

    def raise_edit(*args, **kwargs):
        raise CatalogClarification('ITEM_EDIT_REQUIRED', 'This brand already exists. Use Edit item to change its selling price or purchase cost.')

    monkeypatch.setattr('app.services.catalog_resolution.resolve_item', raise_edit)
    cand = TransactionCandidate(
        schema_version='1.1',
        transaction_type='stock_added',
        items=[LineItem(item_name='Lip Balm', variant_label='Nivea', quantity=5, unit='pieces', unit_price=0, default_unit_price=130)],
    )
    warnings = stock_warnings(None, {'id': 'm1', 'stock_policy': 'WARN_ALLOW'}, cand)
    assert len(warnings) == 1
    assert warnings[0]['code'] == 'ITEM_EDIT_REQUIRED'
    assert warnings[0]['blocked'] is True


def test_fractional_invoice_item_rounds_half_up_to_match_ledger():
    from pdf_service.generate_invoice import InvoiceItem

    item = InvoiceItem(
        name="Sugar",
        quantity=Decimal("0.333"),
        unit="kg",
        unit_price=Decimal("49.99"),
        line_total=Decimal("16.65"),
    )
    assert item.line_total == Decimal("16.65")


def test_invoice_item_name_retains_brand_without_duplication():
    from types import SimpleNamespace
    from app.services.postgres_ledger import _invoice_item_name

    assert _invoice_item_name(
        SimpleNamespace(item_name="Lip Balm", variant_label=None),
        {"label": "Nivea"},
    ) == "Lip Balm (Nivea)"
    assert _invoice_item_name(
        SimpleNamespace(item_name="Lip Balm", variant_label="Unbranded"),
        {"label": "Unbranded"},
    ) == "Lip Balm"
