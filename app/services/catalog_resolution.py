"""Tenant catalog matching and explicit brand selection; preview never writes."""
from decimal import Decimal
from difflib import SequenceMatcher
import re
from uuid import NAMESPACE_URL, uuid5
from app.services import ledger as rules


class CatalogClarification(rules._Hold):
    def __init__(self, status, message, choices=None):
        labels = [f"{c.get('item_name', '')} {c.get('variant_label', '')}".strip() for c in choices or []]
        super().__init__(message + (' Choices: ' + ', '.join(labels) if labels else ''))
        self.status, self.choices = status, choices or []


def product_key(name):
    words = rules._norm(name).split()
    if words:
        word = words[-1]
        if len(word) > 4 and word.endswith('ies'):
            words[-1] = word[:-3] + 'y'
        elif len(word) > 3 and word.endswith('s') and not word.endswith(('ss', 'us', 'is')):
            words[-1] = word[:-1]
    return ' '.join(words)


def variant_label(variant):
    return 'Unbranded' if variant['variant_code'] == 'DEFAULT' else variant['label']


def without_brand(name, label):
    name = ' '.join(name.split())
    if not label or rules._norm(label) in ('unbranded', 'normal', 'plain'):
        return name
    brand = re.escape(' '.join(label.split()))
    stripped = re.sub(r'^(?:' + brand + r')[\s:–-]+|[\s:–(-]+' + brand + r'\)?$', '', name, flags=re.IGNORECASE).strip()
    return stripped or name


def inline_brand_choices(name, products):
    words, proposed = name.split(), []
    for product in products:
        count = len(rules._norm(product['product_name']).split())
        if count and len(words) > count:
            for base, brand in [(' '.join(words[-count:]), ' '.join(words[:-count])),
                                (' '.join(words[:count]), ' '.join(words[count:]))]:
                if product_key(base) == product_key(product['product_name']):
                    proposed.append({'product_id': str(product['id']), 'item_name': product['product_name'], 'variant_label': brand})
    return proposed


def _variants(conn, merchant_id, product_id):
    return conn.execute('''SELECT v.*, b.quantity_on_hand AS current_stock
        FROM product_variants v JOIN variant_inventory_balances b
        ON b.merchant_id=v.merchant_id AND b.variant_id=v.id
        WHERE v.merchant_id=%s AND v.product_id=%s AND v.is_active ORDER BY v.id''',
        (merchant_id, product_id)).fetchall()


def _choices(conn, merchant_id, products):
    names = {str(p['id']): p['product_name'] for p in products}
    variants = conn.execute('''SELECT v.*,b.quantity_on_hand AS current_stock FROM product_variants v
        JOIN variant_inventory_balances b ON b.merchant_id=v.merchant_id AND b.variant_id=v.id
        WHERE v.merchant_id=%s AND v.product_id=ANY(%s::uuid[]) AND v.is_active
        AND (v.default_unit_price IS NOT NULL OR b.quantity_on_hand<>0) ORDER BY v.label''',
        (merchant_id, list(names))).fetchall()
    return [{'product_id': str(v['product_id']), 'variant_id': str(v['id']), 'item_name': names[str(v['product_id'])],
             'variant_label': variant_label(v), 'unit': v['unit'],
             'default_unit_price': str(v['default_unit_price']) if v['default_unit_price'] is not None else None,
             'current_stock': str(v['current_stock'])}
            for v in variants]


def choose_variant(variants, item, kind):
    hits = variants
    if item.variant_id:
        hits = [v for v in hits if str(v['id']) == str(item.variant_id)]
    elif item.variant_label:
        label = rules._norm(item.variant_label)
        hits = [v for v in hits if label in {
            rules._norm(v['label']), *[rules._norm(a) for a in v['aliases']],
            *(['unbranded', 'normal', 'plain'] if v.get('variant_code') == 'DEFAULT' else [])}]
    if len(hits) != 1:
        raise CatalogClarification('VARIANT_REQUIRED', f'Which brand/type of {item.item_name}?',
            [{'variant_id': str(v['id']), 'variant_label': variant_label(v) if 'variant_code' in v else v['label'],
              'default_unit_price': str(v['default_unit_price']) if v['default_unit_price'] is not None else None}
             for v in variants])
    _check_unit(item, hits[0])
    return hits[0]


def _check_unit(item, variant):
    if item.unit and rules._unit_key(item.unit) != rules._unit_key(variant['unit']):
        raise CatalogClarification('UNIT_MISMATCH',
            f"{item.item_name} is stocked in {variant['unit']}, not {item.unit}. How many {variant['unit']} are in one {item.unit}?")


def resolve_item(conn, merchant_id, item, kind, *, create=False):
    # A supplier bill is a stock addition that may also change the saved purchase cost.
    bill = kind == 'supplier_bill'
    kind = 'stock_added' if bill else kind
    item = item.model_copy(update={'item_name': without_brand(item.item_name, item.variant_label)})
    products = conn.execute('SELECT * FROM products WHERE merchant_id=%s AND is_active ORDER BY id', (merchant_id,)).fetchall()
    name_keys = {str(p['id']): {product_key(p['product_name']), *[product_key(a) for a in p['aliases']]} for p in products}
    selected = None
    if item.variant_id:
        selected = conn.execute('SELECT * FROM product_variants WHERE merchant_id=%s AND id=%s AND is_active',
                                (merchant_id, item.variant_id)).fetchone()
        if selected:
            matches = [p for p in products if p['id'] == selected['product_id']]
    if not selected:
        key = product_key(item.item_name)
        matches = [p for p in products if key in {product_key(p['product_name']),
                   product_key(p['sku_code']), *[product_key(a) for a in p['aliases']]}]
        if not matches:
            choices = _choices(conn, merchant_id, products)
            inline = [c for c in choices if c['variant_label'] != 'Unbranded'
                      and without_brand(item.item_name, c['variant_label']) != item.item_name
                      and product_key(without_brand(item.item_name, c['variant_label'])) in name_keys[c['product_id']]]
            if len(inline) == 1 and (not item.variant_label or rules._norm(item.variant_label) == rules._norm(inline[0]['variant_label'])):
                selected = conn.execute('SELECT * FROM product_variants WHERE merchant_id=%s AND id=%s AND is_active',
                                        (merchant_id, inline[0]['variant_id'])).fetchone()
                matches = [p for p in products if str(p['id']) == inline[0]['product_id']]
            elif inline:
                raise CatalogClarification('VARIANT_REQUIRED', 'Confirm the brand included in this item name.', inline)
        if not matches and kind in ('stock_added', 'stock_adjustment'):
            proposed = inline_brand_choices(item.item_name, products)
            if proposed:
                raise CatalogClarification('INLINE_BRAND_CONFIRMATION_REQUIRED',
                    'Is the extra text the brand/type? Confirm the item name and brand separately.', proposed)
        if not matches:
            compound = [c for c in choices if c['variant_label'] != 'Unbranded' and min(len(key), len(c['item_name'])) >= 4
                        and max(SequenceMatcher(None, key, product_key(full)).ratio() for full in
                                [c['variant_label'] + ' ' + c['item_name'], c['item_name'] + ' ' + c['variant_label']]) >= 0.82]
            if compound:
                raise CatalogClarification('ITEM_MATCH_REQUIRED', 'Did you mean this item and brand?', compound)
            similar = [p for p in products if key and (
                set(key.split()).issubset(product_key(p['product_name']).split()) or
                (min(len(key), len(product_key(p['product_name']))) >= 4 and
                 SequenceMatcher(None, key, product_key(p['product_name'])).ratio() >= 0.82))]
            if similar:
                raise CatalogClarification('ITEM_MATCH_REQUIRED', 'Did you mean one of these inventory items?',
                                           _choices(conn, merchant_id, similar))
    if len(matches) > 1:
        raise CatalogClarification('VARIANT_REQUIRED', 'Which item and brand/type?', _choices(conn, merchant_id, matches))
    product = matches[0] if matches else None
    inventory_entry = kind in ('stock_added', 'stock_adjustment')
    label = (item.variant_label or '').strip()
    is_default = not label or rules._norm(label) in ('unbranded', 'normal', 'plain')
    price = item.default_unit_price
    if price is None and kind == 'sale':
        price = item.billed_unit_price if item.billed_unit_price is not None else item.unit_price
    variants = _variants(conn, merchant_id, product['id']) if product else []
    usable = [v for v in variants if v['default_unit_price'] is not None or v['current_stock'] != 0]
    requested = [v for v in variants if (is_default and v['variant_code'] == 'DEFAULT') or
                 (label and rules._norm(label) in {rules._norm(v['label']), *[rules._norm(a) for a in v['aliases']]})]
    if selected:
        requested = [selected]
    new_brand = product and label and not requested
    new_variant = (not product or ((new_brand or not usable or
                   (requested and requested[0]['default_unit_price'] is None)) and inventory_entry))
    if new_variant:
        missing = [name for name, absent in [('unit', not item.unit),
            ('default selling price', inventory_entry and price is None),
            ('brand/type, or Unbranded', inventory_entry and not label),
            ('low-stock level, or 0', bill and item.reorder_level is None)] if absent]
        if missing:
            raise CatalogClarification('ITEM_DETAILS_REQUIRED', f"New item {item.item_name} needs: {'; '.join(missing)}.")
        if kind not in ('sale', 'stock_added', 'stock_adjustment'):
            raise rules._Hold('Unknown product')
        product_id = product['id'] if product else uuid5(NAMESPACE_URL, f'speaksphere:product:{merchant_id}:{product_key(item.item_name)}')
        code = 'DEFAULT' if is_default else 'BRAND-' + uuid5(NAMESPACE_URL, rules._norm(label)).hex[:20]
        variant_id = (next((v['id'] for v in variants if v['variant_code'] == code), None)
                      or uuid5(NAMESPACE_URL, f'speaksphere:variant:{product_id}:{code}'))
        if item.variant_id and str(item.variant_id) != str(variant_id):
            raise rules._Hold('Selected variant does not belong to this item')
        if create:
            if not product:
                conn.execute('''INSERT INTO products(id,merchant_id,sku_code,product_name,unit,default_unit_price,reorder_level)
                    VALUES(%s,%s,%s,%s,%s,%s,%s)''', (product_id, merchant_id, f'SKU-{str(product_id).replace("-", "")[:20]}',
                    item.item_name, item.unit, price if is_default else None, item.reorder_level or 0))
                if is_default:
                    conn.execute("UPDATE product_variants SET id=%s WHERE merchant_id=%s AND product_id=%s AND variant_code='DEFAULT'",
                                 (variant_id, merchant_id, product_id))
            conn.execute('''INSERT INTO product_variants(id,merchant_id,product_id,variant_code,label,unit,default_unit_price,unit_cost,reorder_level)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (merchant_id,product_id,variant_code) DO UPDATE SET
                default_unit_price=EXCLUDED.default_unit_price,unit_cost=EXCLUDED.unit_cost,reorder_level=EXCLUDED.reorder_level''',
                (variant_id, merchant_id, product_id, code, 'Unbranded' if is_default else label, item.unit,
                 price, item.unit_cost or (None if bill else item.unit_cost), item.reorder_level or 0))
        return {'id': product_id, 'variant_id': variant_id, 'unit': item.unit, 'product_name': item.item_name,
                'default_unit_price': rules.to_money(price) if price is not None else None,
                'unit_cost': rules.to_money(item.unit_cost) if item.unit_cost is not None else None,
                'reorder_level': Decimal(str(item.reorder_level or 0)), 'label': 'Unbranded' if is_default else label, 'proposed': True}
    variant = selected or choose_variant(usable or variants, item, kind)
    if inventory_entry and ((item.default_unit_price is not None and rules.to_money(item.default_unit_price) != variant['default_unit_price'])
            or (not bill and item.unit_cost is not None and rules.to_money(item.unit_cost) != variant['unit_cost'])):
        raise CatalogClarification('ITEM_EDIT_REQUIRED', 'This brand already exists. Use Edit item to change its selling price or purchase cost.')
    _check_unit(item, variant)
    if bill and create and item.unit_cost:
        conn.execute('UPDATE product_variants SET unit_cost=%s WHERE merchant_id=%s AND id=%s',
                     (rules.to_money(item.unit_cost), merchant_id, variant['id']))
    return {**product, 'variant_id': variant['id'], 'unit': variant['unit'],
            'default_unit_price': variant['default_unit_price'], 'unit_cost': variant['unit_cost'],
            'reorder_level': variant['reorder_level'], 'label': variant_label(variant), 'proposed': False}


def bind_catalog(conn, merchant_id, candidate):
    """Bind explicit variants and catalog selling prices without catalog writes."""
    candidate = candidate.model_copy(deep=True)
    if candidate.transaction_type.value not in ('sale', 'stock_added', 'stock_adjustment'):
        return candidate
    added_discount = Decimal(0)
    bill = candidate.catalog_kind == 'supplier_bill'
    problems = []
    for item in candidate.items:
        try:
            row = resolve_item(conn, merchant_id, item, candidate.catalog_kind)
        except rules._Hold as exc:
            if not bill:
                raise
            row = None
            problems.append((item, exc))
        if bill:
            missing = [name for name, value in [('quantity', item.quantity),
                       ('purchase price, or 0 when free or unknown', item.unit_cost)] if value is None]
            if missing:
                problems.append((item, CatalogClarification('ITEM_DETAILS_REQUIRED',
                    f"{item.item_name} needs: {'; '.join(missing)}.")))
            if row is None:
                continue
            changed = item.unit_cost and row['unit_cost'] is not None and not row['proposed'] \
                and rules.to_money(item.unit_cost) != row['unit_cost']
            item.previous_unit_cost = float(row['unit_cost']) if changed else None
        item.item_name = row['product_name']
        item.variant_id = str(row['variant_id'])
        item.variant_label = row['label']
        item.unit = row['unit']
        if candidate.transaction_type.value == 'sale' and item.unit_price is None:
            if item.line_total is not None and item.quantity is not None and item.quantity > 0:
                item.unit_price = float(rules.to_money(Decimal(str(item.line_total)) / rules.to_qty(item.quantity)))
            elif row['default_unit_price'] is not None:
                item.unit_price = float(row['default_unit_price'])
        if candidate.transaction_type.value == 'sale' and item.unit_price is not None:
            billed = rules.to_money(item.billed_unit_price if item.billed_unit_price is not None else item.unit_price)
            listed = row['default_unit_price']
            if listed and listed * Decimal('0.75') <= billed < listed and item.billed_unit_price is None:
                if item.quantity is None:
                    raise rules._Hold('Quantity is required before calculating a discount')
                gross = rules.to_money(listed * rules.to_qty(item.quantity))
                net = rules.to_money(billed * rules.to_qty(item.quantity))
                item.billed_unit_price, item.unit_price, item.line_total = float(billed), float(listed), float(gross)
                added_discount += gross - net
    if len(problems) == 1:
        raise problems[0][1]
    if problems:
        # A long bill reports every gap at once, so the merchant is not sent back item by item.
        raise CatalogClarification('BILL_DETAILS_REQUIRED', 'Some items on this bill need answers. Ask about them one at a time.',
            [{'item_name': item.item_name, 'status': getattr(exc, 'status', 'REVIEW_REQUIRED'),
              'message': str(exc), 'choices': getattr(exc, 'choices', [])} for item, exc in problems])
    if added_discount:
        candidate.discount_amount = float(rules.to_money(candidate.discount_amount or 0) + added_discount)
        candidate.subtotal = float(sum((rules.to_money(i.line_total) if i.line_total is not None else
            rules.to_money(Decimal(str(i.quantity)) * Decimal(str(i.unit_price))) for i in candidate.items), Decimal(0)))
    return candidate


def draft_matches(items, item):
    """Lines of a waiting draft that this item refers to, by variant or by name and optional brand."""
    if item.variant_id:
        return [d for d in items if d.variant_id == item.variant_id]
    return [d for d in items
            if product_key(without_brand(item.item_name, d.variant_label)) == product_key(d.item_name)
            and (not item.variant_label or rules._norm(item.variant_label) == rules._norm(d.variant_label))]


def normalize_bill(candidate):
    """Turn the lines printed on a supplier bill into stock units with a purchase cost for each unit."""
    for item in candidate.items:
        cost = item.unit_cost if item.unit_cost is not None else item.unit_price
        if cost is None and item.line_total is not None and item.quantity:
            cost = item.line_total / item.quantity
        if item.stock_unit and rules._unit_key(item.stock_unit) != rules._unit_key(item.unit):
            if not item.units_per_pack:
                raise CatalogClarification('UNIT_MISMATCH',
                    f"How many {item.stock_unit} are in one {item.unit or 'billed unit'} of {item.item_name}?")
            if item.quantity is not None:
                item.quantity = float(rules.to_qty(Decimal(str(item.quantity)) * Decimal(str(item.units_per_pack))))
            if cost is not None:
                cost = Decimal(str(cost)) / Decimal(str(item.units_per_pack))
            item.unit = item.stock_unit
        elif item.units_per_pack and not item.stock_unit and item.units_per_pack != 1:
            raise CatalogClarification('UNIT_MISMATCH', f'In which unit do you keep stock of {item.item_name}?')
        item.unit_cost = float(rules.to_money(cost)) if cost is not None else None
        # Purchase prices must never reach the selling-price or revenue checks.
        item.unit_price = item.line_total = item.billed_unit_price = None
        item.units_per_pack = item.stock_unit = item.previous_unit_cost = None


def combine_lines(items):
    """Add up lines for the same variant. Different prices give the average cost, ignoring free lines."""
    grouped = {}
    for item in items:
        grouped.setdefault(item.variant_id or id(item), []).append(item)
    combined = []
    for lines in grouped.values():
        item = lines[0]
        if len(lines) > 1:
            quantity = [Decimal(str(line.quantity)) for line in lines]
            paid = [(q, Decimal(str(line.unit_cost))) for q, line in zip(quantity, lines) if line.unit_cost]
            item.quantity = float(sum(quantity))
            if paid:
                item.unit_cost = float(rules.to_money(sum(q * c for q, c in paid) / sum(q for q, _ in paid)))
        combined.append(item)
    return combined
