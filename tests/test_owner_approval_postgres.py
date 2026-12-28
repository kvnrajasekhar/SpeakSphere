"""Owner exception grants are tenant, revision and policy bound."""
from uuid import uuid4

import pytest

from tests.test_identity_postgres import account
from tests.test_variant_catalog import sale
from app.services import postgres_ledger as ledger
from app.services.owner_approval import check
from app.services.owner_approval import policy_reasons
from app.schemas.transaction import TransactionCandidate
from datetime import date
from decimal import Decimal


def test_below_cost_approval_and_policy_change(account):
    _, db, mid, _ = account
    with db.transaction(mid) as conn:
        product = conn.execute("""INSERT INTO products(merchant_id,sku_code,product_name,unit,default_unit_price)
            VALUES(%s,'APPROVAL','Cotton Shirt','pieces',500) RETURNING id""", (mid,)).fetchone()['id']
        conn.execute('UPDATE product_variants SET unit_cost=480 WHERE merchant_id=%s AND product_id=%s', (mid,product))
    staged = ledger.stage_candidate(mid,'approval-sale',sale(),source_channel='DASHBOARD',db=db)
    row = ledger.get_candidate_record(mid,staged.candidate_id,db=db)
    revision = row['snapshot_sha256']
    def commit():
        return ledger.confirm_and_commit(mid,staged.candidate_id,confirmed_by=mid,
            confirmation_request_id='owner-confirm',expected_snapshot_sha256=revision,db=db)
    assert check(mid,staged.candidate_id,revision,db=db)['status']=='REQUIRES_OWNER_APPROVAL'
    with pytest.raises(ledger.rules.NotAuthorizedError,match='REQUIRES_OWNER_APPROVAL'):
        commit()
    policy = check(mid,staged.candidate_id,revision,db=db)['policy_digest']
    assert check(mid,staged.candidate_id,revision,approve=True,expected_policy_digest=policy,db=db)['status']=='OWNER_APPROVED'
    assert check(mid,staged.candidate_id,revision,db=db)['status']=='OWNER_APPROVED'
    with db.transaction(str(uuid4())) as conn:
        assert conn.execute('SELECT * FROM owner_approvals').fetchall()==[]
        assert conn.execute('SELECT * FROM projection_outbox').fetchall()==[]
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n']==0
        conn.execute('UPDATE product_variants SET unit_cost=490 WHERE merchant_id=%s AND product_id=%s',(mid,product))
    with pytest.raises(ledger.rules.NotAuthorizedError,match='REQUIRES_OWNER_APPROVAL'):
        commit()
    assert check(mid,staged.candidate_id,revision,db=db)['status']=='REQUIRES_OWNER_APPROVAL'
    with pytest.raises(ledger.rules.StaleConfirmationError):
        check(mid,staged.candidate_id,revision,approve=True,expected_policy_digest=policy,db=db)
    policy = check(mid,staged.candidate_id,revision,db=db)['policy_digest']
    check(mid,staged.candidate_id,revision,approve=True,expected_policy_digest=policy,db=db)
    result=commit()
    assert commit().txn_id==result.txn_id
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n']==1
        assert conn.execute("SELECT count(*) AS n FROM projection_outbox WHERE payload->>'status'='COMMITTED'").fetchone()['n']==1


def test_split_credit_requires_exact_owner_policy_ack(account):
    _,db,mid,_=account
    with db.transaction(mid) as conn:
        buyer=conn.execute("INSERT INTO parties(merchant_id,display_name,party_type,credit_limit) VALUES(%s,'Buyer','CUSTOMER',100) RETURNING id",(mid,)).fetchone()['id']
    candidate=type(sale()).model_validate({**sale().model_dump(),'buyer_name':'Buyer','customer_id':str(buyer),'amount_paid':500,
        'credit_amount':420,'payment_status':'partial',
        'payments':[{'method':'cash','amount':200},{'method':'upi','amount':300}]})
    staged=ledger.stage_candidate(mid,'credit-split',candidate,source_channel='DASHBOARD',db=db)
    row=ledger.get_candidate_record(mid,staged.candidate_id,db=db)
    result=check(mid,staged.candidate_id,row['snapshot_sha256'],db=db)
    assert result['status']=='REQUIRES_OWNER_APPROVAL'
    assert any(reason.startswith('CREDIT_LIMIT:') for reason in result['reasons'])
    check(mid,staged.candidate_id,row['snapshot_sha256'],approve=True,
          expected_policy_digest=result['policy_digest'],db=db)
    committed=ledger.confirm_and_commit(mid,staged.candidate_id,confirmed_by=mid,
        expected_snapshot_sha256=row['snapshot_sha256'],db=db)
    assert committed.received_amount==500 and committed.party_balance==420


def test_item_discount_is_not_spread_over_another_items_margin():
    candidate=TransactionCandidate(transaction_type='sale',validation_status='ACCEPTED',
        items=[dict(item_name='A',quantity=1,unit='pieces',unit_price=500,billed_unit_price=375,line_total=500),
               dict(item_name='B',quantity=1,unit='pieces',unit_price=1000,line_total=1000)],
        subtotal=1500,discount_amount=125,total_amount=1375,amount_paid=1375,credit_amount=0,
        payments=[dict(method='cash',amount=1375)],payment_status='paid')
    plan=ledger.rules._plan_from_snapshot(candidate,date.today())
    reasons=policy_reasons(plan,candidate,{0:{'unit_cost':Decimal(400)},1:{'unit_cost':Decimal(0)}},None,Decimal(0))
    assert len(reasons)==1 and reasons[0].startswith('BELOW_COST: item 1')
