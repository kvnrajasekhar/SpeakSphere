"""Which saved customer a draft belongs to. The name is only a label; the phone number separates two people."""
import re

from app.services import ledger as rules
from app.services.catalog_resolution import CatalogClarification


class CustomerClarification(CatalogClarification):
    """The merchant must choose the customer or give a phone number. Choices keep their IDs for tool calls only."""

    def __init__(self, status, message, rows=()):
        rules._Hold.__init__(self, message + (' Saved: ' + ', '.join(_label(r) for r in rows) + '.' if rows else ''))
        self.status = status
        self.choices = [{'customer_id': str(r['id']), 'name': r['display_name'],
                         'phone_ending': (r['phone_e164'] or '')[-4:] or None, 'owes': str(r['udhaar_balance'])} for r in rows]


def _label(row):
    ending = f" ending {row['phone_e164'][-4:]}" if row['phone_e164'] else ''
    return f"{row['display_name']}{ending} owes {rules.to_money(row['udhaar_balance'])}"


def normalize_phone(text):
    """An Indian mobile number as +91XXXXXXXXXX. Digits may be typed in any script."""
    digits = ''.join(str(int(c)) for c in text or '' if c.isdecimal())
    if len(digits) > 10:
        digits = re.sub(r'^(91|0)', '', digits)
    if not re.fullmatch(r'[6-9]\d{9}', digits):
        raise CustomerClarification('PHONE_INVALID', 'The phone number must be a 10-digit mobile number.')
    return '+91' + digits


def _owes(snapshot):
    """Whether this draft changes what a customer owes, so the right person matters."""
    kind = snapshot.transaction_type.value
    return kind == 'payment_received' or (kind == 'sale' and (snapshot.credit_amount or 0) > 0)


def _rows(conn, merchant_id, lock=''):
    return conn.execute(
        """SELECT p.*,b.udhaar_balance FROM parties p JOIN party_balances b
        ON b.merchant_id=p.merchant_id AND b.party_id=p.id WHERE p.merchant_id=%s ORDER BY p.id""" + lock,
        (merchant_id,),
    ).fetchall()


def _named(rows, name):
    key = rules._norm(name or '')
    return [r for r in rows if key and key in {rules._norm(r['display_name']), *map(rules._norm, r['aliases'])}]


def find_customer(rows, snapshot, *, owes, ask=True):
    """Return (saved customer, is_new). Neither means a fully paid sale to a name that several customers share.

    ask=False keeps the older rule for WhatsApp drafts, which cannot answer the question: one saved name is that customer.
    """
    name = snapshot.buyer_name
    named = _named(rows, name)
    phone = normalize_phone(snapshot.buyer_phone) if snapshot.buyer_phone else None
    both = [r for r in named if phone and r['phone_e164'] == phone]
    chosen = next((r for r in rows if str(r['id']) == str(snapshot.customer_id)), None)
    if chosen and both and chosen['phone_e164']:
        return both[0], False  # The number the merchant gave is this customer's own
    if chosen and (not name or chosen in named):
        if phone and chosen['phone_e164'] != phone and (chosen['phone_e164'] or both):
            raise CustomerClarification('CUSTOMER_REQUIRED', f'This is not the number saved for {chosen["display_name"]}. '
                'Is this another customer? A changed number is edited in the Customer balances list.', both or [chosen])
        return chosen, False
    if both:
        return both[0], False
    if not owes:
        return (named[0], False) if len(named) == 1 and not phone else (None, not named)
    if snapshot.new_customer:
        if named and not phone:
            raise CustomerClarification('CUSTOMER_PHONE_REQUIRED', f'Another customer is already called {name}. '
                'Ask for the new customer\'s phone number, or a fuller name such as first name and surname.')
        return None, True
    if phone:
        others = [r for r in rows if r['phone_e164'] == phone]
        if others or named:
            raise CustomerClarification('CUSTOMER_REQUIRED', 'Is this one of these saved customers, or a new customer?', others or named)
        return None, True
    if len(named) == 1 and (not ask or snapshot.transaction_type.value == 'payment_received'):
        return named[0], False
    if named:
        raise CustomerClarification('CUSTOMER_REQUIRED', f'Which {name} is this, or is it a new customer?', named)
    return None, True


def bind_customer(conn, merchant_id, candidate):
    """Fix the chosen customer on a draft that changes a balance. Reads only."""
    candidate = candidate.model_copy(deep=True)
    if candidate.transaction_type.value not in ('sale', 'payment_received'):
        return candidate
    rows = _rows(conn, merchant_id)
    if not candidate.buyer_name and candidate.buyer_phone:
        phone = normalize_phone(candidate.buyer_phone)
        owners = [r for r in rows if r['phone_e164'] == phone]
        if len(owners) != 1:
            raise CustomerClarification('CUSTOMER_REQUIRED', 'Whose phone number is this? Ask for the name.', owners)
        candidate.buyer_name = owners[0]['display_name']
    if not candidate.buyer_name and not candidate.customer_id:
        return candidate
    owes = _owes(candidate)
    party, is_new = find_customer(rows, candidate, owes=owes)
    explicit = owes or (party and str(party['id']) == str(candidate.customer_id))
    candidate.customer_id = str(party['id']) if party and explicit else None
    if party and explicit:
        candidate.buyer_name, candidate.new_customer = party['display_name'], False
    if candidate.buyer_phone:
        candidate.buyer_phone = None if party and party['phone_e164'] else normalize_phone(candidate.buyer_phone)
    return candidate


def keep_same_customer(old, new):
    """Facts of the earlier customer that must be dropped when a correction names somebody else."""
    renamed = new.buyer_name and rules._norm(new.buyer_name) != rules._norm(old.buyer_name or '')
    if not (renamed or new.new_customer or (new.customer_id and new.customer_id != old.customer_id)):
        return {}
    return {name: getattr(new, name) for name in ('customer_id', 'buyer_phone', 'new_customer')}


def customer_for_posting(conn, merchant_id, plan, snapshot, *, preview, ask):
    party, is_new = find_customer(_rows(conn, merchant_id, '' if preview else ' FOR UPDATE OF p'), snapshot,
                                  owes=plan.credit > 0 or plan.kind == 'payment_received', ask=ask)
    if preview:
        return party
    phone = normalize_phone(snapshot.buyer_phone) if snapshot.buyer_phone else None
    if is_new:
        return conn.execute(
            """INSERT INTO parties (merchant_id, display_name, party_type, phone_e164)
            VALUES (%s, %s, 'CUSTOMER', %s) RETURNING *""",
            (merchant_id, plan.party_name, phone),
        ).fetchone()
    if party and phone and not party['phone_e164']:
        conn.execute('UPDATE parties SET phone_e164=%s WHERE merchant_id=%s AND id=%s', (phone, merchant_id, party['id']))
    return party


def set_phone(conn, merchant_id, party_id, text):
    phone = normalize_phone(text)
    rows = _rows(conn, merchant_id, ' FOR UPDATE OF p')
    party = next((r for r in rows if str(r['id']) == str(party_id)), None)
    if not party:
        raise rules.PartyNotFoundError('Party unavailable')
    if any(r['phone_e164'] == phone and r['id'] != party['id'] for r in _named(rows, party['display_name'])):
        raise CustomerClarification('CUSTOMER_EXISTS', 'Another customer already has this name and number.')
    conn.execute('UPDATE parties SET phone_e164=%s WHERE merchant_id=%s AND id=%s', (phone, merchant_id, party['id']))
    return phone
