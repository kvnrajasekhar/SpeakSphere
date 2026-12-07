"""Atomic catalog edits and audited stock corrections for one authenticated variant."""
from contextlib import contextmanager
from hashlib import sha256
from uuid import UUID, NAMESPACE_URL, uuid5
from psycopg.types.json import Jsonb
from app.schemas.inventory import InventoryEdit
from app.schemas.transaction import LineItem, TransactionCandidate
from app.services import postgres_ledger as ledger
from app.services.catalog_resolution import CatalogClarification, inline_brand_choices, product_key, without_brand


class _CurrentTransaction:
    # Reuse the guarded ledger without committing catalog changes ahead of stock corrections.
    def __init__(self, conn):
        self.conn = conn

    @contextmanager
    def transaction(self, merchant_id):
        yield self.conn


def update_inventory_item(merchant_id, variant_id, changes: InventoryEdit, *, db=None):
    variant_id = str(UUID(str(variant_id)))
    request_hash = sha256((variant_id + changes.model_dump_json(exclude={'request_id'})).encode()).hexdigest()
    with (db or ledger.get_db()).transaction(merchant_id) as conn:
        ledger._merchant(conn, merchant_id, merchant_id, True)
        cached = conn.execute('''SELECT request_hash,response_data FROM idempotency_keys
            WHERE merchant_id=%s AND operation='inventory_edit' AND request_id=%s''',
            (merchant_id, changes.request_id)).fetchone()
        if cached:
            if cached['request_hash'] != request_hash:
                raise ledger.rules.IdempotencyConflictError('Request ID belongs to different inventory changes')
            return ledger.rules.InventoryStock.model_validate(cached['response_data'])
        rows = ledger._inventory_rows(conn, merchant_id, variant_id)
        if not rows:
            raise ledger.rules.InventoryNotFoundError('Inventory variant unavailable')
        row = rows[0]
        current = ledger._inventory_row(row)
        if current.revision != changes.revision:
            raise ledger.rules.StaleConfirmationError('Inventory changed. Refresh before saving.')
        fields = changes.model_dump(exclude_unset=True, exclude={'request_id', 'revision', 'current_stock'})
        if 'item_name' in fields:
            fields['item_name'] = without_brand(fields['item_name'], fields.get('variant_label', current.variant_label))
            proposed = inline_brand_choices(fields['item_name'], [{'id': row['product_id'], 'product_name': current.item_name}])
            if proposed:
                raise CatalogClarification('INLINE_BRAND_CONFIRMATION_REQUIRED',
                    'Confirm the item name and brand separately before saving.', proposed)
        if 'item_name' in fields:
            other_names = conn.execute('SELECT id,product_name FROM products WHERE merchant_id=%s AND id<>%s AND is_active',
                                       (merchant_id, row['product_id'])).fetchall()
            if any(product_key(p['product_name']) == product_key(fields['item_name']) for p in other_names):
                raise ledger.rules.InvalidStateError('Another catalog item already has this name')
            conn.execute('''UPDATE products SET aliases=CASE WHEN product_name<>%s THEN array_append(aliases,product_name) ELSE aliases END,
                product_name=%s WHERE merchant_id=%s AND id=%s''',
                (fields['item_name'], fields['item_name'], merchant_id, row['product_id']))
        label = fields.get('variant_label', current.variant_label)
        code = ('DEFAULT' if ledger.rules._norm(label) in ('unbranded', 'normal', 'plain') else
                'BRAND-' + uuid5(NAMESPACE_URL, ledger.rules._norm(label)).hex[:20])
        if 'variant_label' in fields:
            duplicate = conn.execute('''SELECT id FROM product_variants WHERE merchant_id=%s AND product_id=%s
                AND id<>%s AND is_active AND (lower(label)=lower(%s) OR variant_code=%s)''',
                (merchant_id, row['product_id'], variant_id, label, code)).fetchone()
            if duplicate:
                raise ledger.rules.InvalidStateError('That brand/type already exists. Select its inventory card.')
        conn.execute('''UPDATE product_variants SET label=%s,variant_code=%s,default_unit_price=%s,unit_cost=%s,reorder_level=%s
            WHERE merchant_id=%s AND id=%s''',
            ('Unbranded' if code == 'DEFAULT' else label, code if 'variant_label' in fields else row['variant_code'],
             fields.get('default_unit_price', current.default_unit_price), fields.get('unit_cost', current.unit_cost),
             fields.get('reorder_level', current.reorder_level), merchant_id, variant_id))
        if changes.current_stock is not None:
            delta = ledger.rules.to_qty(changes.current_stock) - current.current_stock
            if delta:
                candidate = TransactionCandidate(transaction_type='stock_adjustment', validation_status='ACCEPTED',
                    items=[LineItem(item_name=fields.get('item_name', current.item_name), variant_id=variant_id,
                                    unit=current.unit, quantity=float(delta), unit_price=0)])
                bound_db = _CurrentTransaction(conn)
                staged = ledger.stage_candidate(merchant_id, f'inventory-edit:{changes.request_id}', candidate,
                                                 source_channel='DASHBOARD', db=bound_db)
                record = ledger.get_candidate_record(merchant_id, staged.candidate_id, db=bound_db)
                ledger.confirm_and_commit(merchant_id, staged.candidate_id, confirmed_by=merchant_id,
                    confirmation_request_id=f'inventory-confirm:{changes.request_id}',
                    expected_snapshot_sha256=record['snapshot_sha256'], db=bound_db)
        updated = ledger._inventory_row(ledger._inventory_rows(conn, merchant_id, variant_id)[0])
        conn.execute('''INSERT INTO idempotency_keys(merchant_id,operation,request_id,request_hash,response_data)
            VALUES(%s,'inventory_edit',%s,%s,%s)''',
            (merchant_id, changes.request_id, request_hash, Jsonb(updated.model_dump(mode='json'))))
        return updated
