"""Deterministic tenant catalog resolution; preview never creates catalog rows."""
from decimal import Decimal
from uuid import NAMESPACE_URL, uuid5
from app.services import ledger as rules


def choose_variant(variants, item, kind):
    hits = variants
    if item.variant_id:
        hits = [v for v in hits if str(v['id']) == str(item.variant_id)]
    elif item.variant_label:
        label = rules._norm(item.variant_label)
        hits = [v for v in hits if label in {rules._norm(v['label']), *[rules._norm(a) for a in v['aliases']]}]
    else:
        price = item.billed_unit_price if item.billed_unit_price is not None else item.unit_price
        if price is not None:
            price = rules.to_money(price)
            exact = [v for v in hits if v['default_unit_price'] is not None and v['default_unit_price'] == price]
            if exact:
                hits = exact
            elif kind == 'sale':
                discounts = [v for v in hits if v['default_unit_price'] and
                    v['default_unit_price'] * Decimal('0.75') <= price < v['default_unit_price']]
                if discounts:
                    hits = discounts
                elif len(hits) != 1:
                    hits = []
            elif len(hits) > 1:
                hits = []
    if len(hits) != 1:
        code = 'AMBIGUOUS_VARIANT' if len(hits) > 1 else 'VARIANT_DISAMBIGUATION_REQUIRED'
        raise rules._Hold(f'{code}: choose a variant for {item.item_name}')
    variant = hits[0]
    if item.unit and rules._unit_key(item.unit) != rules._unit_key(variant['unit']):
        raise rules._Hold('Item unit differs from catalog variant')
    return variant


def resolve_item(conn, merchant_id, item, kind, *, create=False):
    products = conn.execute('SELECT * FROM products WHERE merchant_id=%s AND is_active ORDER BY id', (merchant_id,)).fetchall()
    matches = {str(p['id']): p for p in products if rules._name_matches(
        {**p, 'item_name': p['product_name']}, str(p['id']), item.item_name, ('item_name', 'aliases', 'sku_code'))}
    if len(matches) > 1:
        raise rules._Hold('AMBIGUOUS_VARIANT: multiple products match')
    if not matches:
        if not item.unit or kind not in ('sale', 'stock_added', 'stock_adjustment'):
            raise rules._Hold('Unknown product requires a name and explicit unit')
        product_id = uuid5(NAMESPACE_URL, f'speaksphere:product:{merchant_id}:{rules._norm(item.item_name)}')
        variant_id = uuid5(NAMESPACE_URL, f'speaksphere:variant:{product_id}:DEFAULT')
        if item.variant_id and str(item.variant_id) != str(variant_id):
            raise rules._Hold('Selected variant does not belong to this product')
        price = item.billed_unit_price if item.billed_unit_price is not None else item.unit_price
        if create:
            conn.execute('''INSERT INTO products(id,merchant_id,sku_code,product_name,unit,default_unit_price)
                VALUES(%s,%s,%s,%s,%s,%s)''', (product_id, merchant_id, f'SKU-{product_id.hex[:20]}', item.item_name, item.unit, price))
            # Fresh-schema trigger creates DEFAULT; assign its deterministic proposal ID before any references exist.
            conn.execute("UPDATE product_variants SET id=%s WHERE merchant_id=%s AND product_id=%s AND variant_code='DEFAULT'",
                (variant_id, merchant_id, product_id))
        return {'id': product_id, 'variant_id': variant_id, 'unit': item.unit,
            'default_unit_price': rules.to_money(price) if price is not None else None,
            'unit_cost': None, 'label': item.variant_label or item.item_name, 'proposed': True}
    product = next(iter(matches.values()))
    variants = conn.execute('SELECT * FROM product_variants WHERE merchant_id=%s AND product_id=%s AND is_active ORDER BY id',
        (merchant_id, product['id'])).fetchall()
    variant = choose_variant(variants, item, kind)
    return {**product, 'variant_id': variant['id'], 'unit': variant['unit'],
        'default_unit_price': variant['default_unit_price'], 'unit_cost': variant['unit_cost'],
        'label': variant['label'], 'proposed': False}


def bind_catalog(conn, merchant_id, candidate):
    """Bind variant and list/billed price into the reviewed snapshot, without catalog writes."""
    candidate = candidate.model_copy(deep=True)
    if candidate.transaction_type.value not in ('sale', 'stock_added', 'stock_adjustment'):
        return candidate
    added_discount = Decimal(0)
    for item in candidate.items:
        row = resolve_item(conn, merchant_id, item, candidate.transaction_type.value)
        item.variant_id = str(row['variant_id'])
        # An inferred default label must not later be interpreted as an explicit variant-name clue.
        if candidate.transaction_type.value == 'sale' and item.unit_price is not None:
            billed = rules.to_money(item.billed_unit_price if item.billed_unit_price is not None else item.unit_price)
            listed = row['default_unit_price']
            if listed and listed * Decimal('0.75') <= billed < listed and item.billed_unit_price is None:
                if item.quantity is None:
                    raise rules._Hold('Quantity is required before calculating a discount')
                gross = rules.to_money(listed * rules.to_qty(item.quantity))
                net = rules.to_money(billed * rules.to_qty(item.quantity))
                item.billed_unit_price = float(billed)
                item.unit_price = float(listed)
                item.line_total = float(gross)
                added_discount += gross - net
    if added_discount:
        candidate.discount_amount = float(rules.to_money(candidate.discount_amount or 0) + added_discount)
        candidate.subtotal = float(sum((rules.to_money(i.line_total) if i.line_total is not None else
            rules.to_money(Decimal(str(i.quantity)) * Decimal(str(i.unit_price))) for i in candidate.items), Decimal(0)))
    return candidate
