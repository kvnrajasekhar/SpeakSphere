"""Exact-snapshot owner approval. Firestore is a projection, never approval authority."""
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import json
import re
from psycopg.types.json import Jsonb
from app.services import ledger as rules
from app.services.firestore_projection import enqueue


def period_credit(conn, merchant_id, plan, party):
    """The owner's daily and monthly limits, with the credit this customer already took in each."""
    from app.services import postgres_ledger as ledger
    limits = ledger.period_credit_limits(ledger._merchant(conn, merchant_id))
    if plan.kind != 'sale' or plan.credit <= 0 or not limits:
        return []
    given = ledger.credit_given(conn, merchant_id, plan.business_date).get(party['id'], {}) if party else {}
    return [(period, given.get(period, Decimal(0)), limit) for period, limit in limits]


def policy_reasons(plan, snapshot, products, party, balance, periods=()):
    reasons=[]
    if plan.kind!='sale': return reasons
    limit = party['credit_limit'] if party else None
    if limit is not None and plan.credit > 0 and balance + plan.credit > limit:
        reasons.append(f"CREDIT_LIMIT: outstanding {balance} + credit {plan.credit} > limit {limit}")
    for period, given, period_limit in periods:
        # to_money keeps this text, and its approval digest, the same before and after the customer is created.
        if given + plan.credit > period_limit:
            reasons.append(f"{period}_CREDIT_LIMIT: already given {rules.to_money(given)} + this sale {plan.credit} > limit {period_limit}")
    gross=sum((line.line_total for line in plan.lines),Decimal(0))
    line_discounts = []
    for line, item in zip(plan.lines, snapshot.items):
        discount = Decimal(0)
        if item.billed_unit_price is not None:
            discount = line.line_total - rules.to_money(Decimal(str(item.billed_unit_price))*line.quantity)
        if discount < 0:
            raise rules.InvalidStateError('Billed price cannot exceed the staged list price')
        line_discounts.append(discount)
    bound_discount = sum(line_discounts, Decimal(0))
    if bound_discount > plan.discount:
        raise rules.InvalidStateError('Bound item discounts exceed the transaction discount')
    remaining_discount = plan.discount - bound_discount
    net_base = gross - bound_discount
    for index,line in enumerate(plan.lines):
        cost=products[index]['unit_cost']
        net = line.line_total-line_discounts[index]
        effective=net*(net_base-remaining_discount)/net_base if net_base else Decimal(0)
        if cost is not None and effective < cost*line.quantity:
            reasons.append(f"BELOW_COST: item {index+1} net {effective.quantize(Decimal('0.01'))} < cost {cost*line.quantity}")
    return reasons


def digest(reasons):
    return hashlib.sha256(json.dumps(reasons,sort_keys=True).encode()).hexdigest()


def enforce(conn, merchant_id, candidate, plan, snapshot, products, party, balance):
    reasons=policy_reasons(plan,snapshot,products,party,balance,period_credit(conn,merchant_id,plan,party))
    if reasons and not conn.execute('''SELECT 1 FROM owner_approvals WHERE merchant_id=%s AND candidate_id=%s
        AND snapshot_sha256=%s AND policy_digest=%s AND approved_by=%s AND expires_at>now()''',
        (merchant_id,candidate['id'],candidate['snapshot_sha256'],digest(reasons),merchant_id)).fetchone():
        raise rules.NotAuthorizedError('REQUIRES_OWNER_APPROVAL: '+ '; '.join(reasons))
    return reasons


def check(merchant_id,candidate_id,revision,*,approve=False,expected_policy_digest=None,db=None):
    from app.services import postgres_ledger as ledger
    db=db or ledger.get_db()
    with db.transaction(merchant_id) as conn:
        ledger._merchant(conn,merchant_id,merchant_id,True)
        row=ledger._candidate(conn,merchant_id,candidate_id,True)
        if row['snapshot_sha256']!=revision or row['posting_status']!='PENDING_CONFIRMATION' or row['expires_at']<=datetime.now(timezone.utc):
            raise rules.InvalidStateError('Candidate changed, expired or needs review')
        snapshot,posting=ledger._assessed(row['extracted_snapshot'],ledger._merchant(conn,merchant_id))
        if posting!=ledger.PostingStatus.PENDING_CONFIRMATION:
            raise rules.InvalidStateError('Candidate requires validation')
        plan=rules._plan_from_snapshot(snapshot,datetime.now(rules.IST).date())
        products,party=ledger._catalog(conn,merchant_id,plan,snapshot=snapshot,preview=True)
        balance=Decimal(0)
        if party:
            balance=conn.execute('SELECT udhaar_balance FROM party_balances WHERE merchant_id=%s AND party_id=%s',
                (merchant_id,party['id'])).fetchone()['udhaar_balance']
        reasons=policy_reasons(plan,snapshot,products,party,balance,period_credit(conn,merchant_id,plan,party))
        policy_digest = digest(reasons)
        if approve and expected_policy_digest != policy_digest:
            raise rules.StaleConfirmationError('Policy changed; review the current exception reasons')
        if approve and reasons:
            conn.execute('''INSERT INTO owner_approvals(merchant_id,candidate_id,snapshot_sha256,policy_digest,reasons,approved_by,expires_at)
                VALUES(%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING''',
                (merchant_id,candidate_id,revision,digest(reasons),Jsonb(reasons),merchant_id,row['expires_at']))
        approved = bool(reasons and conn.execute('''SELECT 1 FROM owner_approvals
            WHERE merchant_id=%s AND candidate_id=%s AND snapshot_sha256=%s
            AND policy_digest=%s AND approved_by=%s AND expires_at>now()''',
            (merchant_id,candidate_id,revision,digest(reasons),merchant_id)).fetchone())
        warnings = ledger.stock_warnings(conn, ledger._merchant(conn, merchant_id), snapshot)
        result={'candidate_id':str(candidate_id),'revision':revision,'reasons':reasons,
            'stock_warnings': warnings,
            'policy_digest':policy_digest,'expires_at':row['expires_at'].isoformat(),
            'status': 'OWNER_APPROVED' if approved else 'REQUIRES_OWNER_APPROVAL' if reasons else 'VALIDATED'}
        if reasons:
            source = conn.execute('SELECT external_message_id FROM workflow_messages WHERE merchant_id=%s AND id=%s',
                                  (merchant_id,row['source_message_id'])).fetchone()['external_message_id']
            match = re.match(r'^voice:([a-f0-9]{32}):',source)
            session_id = match[1] if match else str(merchant_id)
            enqueue(conn,merchant_id,f'sessions/{session_id}/approvals/{candidate_id}',
                {**result,'state':'APPROVED' if approved else 'PENDING_OWNER'})
        return result
