"""Real PostgreSQL compensating undo, idempotency, expiry and tenant gates."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from concurrent.futures import ThreadPoolExecutor
from tests.test_identity_postgres import account
from tests.test_variant_catalog import sale, post
from app.services import reversal, postgres_ledger as ledger
from app.schemas.transaction import TransactionCandidate


def test_sale_undo_restores_stock_money_and_is_idempotent(account):
    _,db,mid,_=account
    original=post(db,mid,sale(),'original')
    preview=reversal.stage(mid,original.txn_id,'undo-intent',db=db)
    assert reversal.stage(mid,original.txn_id,'undo-intent',db=db)==preview
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n']==1
    with pytest.raises(ledger.rules.StaleConfirmationError):
        reversal.confirm(mid,preview['candidate_id'],'0'*64,'confirm',db=db)
    with pytest.raises(ledger.rules.MerchantNotFoundError):
        reversal.confirm(str(uuid4()),preview['candidate_id'],preview['revision'],'confirm',db=db)
    result=reversal.confirm(mid,preview['candidate_id'],preview['revision'],'confirm',db=db)
    replay=reversal.confirm(mid,preview['candidate_id'],preview['revision'],'confirm',db=db)
    assert result['transaction_id']==replay['transaction_id'] and replay['idempotent_replay']
    with db.transaction(mid) as conn:
        assert conn.execute('SELECT sum(quantity_delta) AS n FROM inventory_movements').fetchone()['n']==0
        assert conn.execute("SELECT sum(CASE direction WHEN 'RECEIVED' THEN amount ELSE -amount END) AS n FROM payments").fetchone()['n']==0
        assert conn.execute('SELECT count(*) AS n FROM transactions').fetchone()['n']==2
        assert conn.execute('SELECT count(*) AS n FROM invoices').fetchone()['n']==1
        sums=conn.execute('SELECT account_code,sum(debit-credit) AS n FROM journal_lines GROUP BY account_code').fetchall()
        assert all(r['n']==0 for r in sums)
    with pytest.raises(ledger.rules.InvalidStateError):
        reversal.stage(mid,original.txn_id,'second-undo',db=db)


def test_only_latest_gate(account):
    _,db,mid,_=account
    first=post(db,mid,sale(),'first')
    preview=reversal.stage(mid,first.txn_id,'undo-first',db=db)
    post(db,mid,sale(),'second')
    with pytest.raises(ledger.rules.InvalidStateError):
        reversal.confirm(mid,preview['candidate_id'],preview['revision'],'confirm',db=db)
    with pytest.raises(ledger.rules.InvalidStateError):
        reversal.stage(mid,first.txn_id,'undo-older',db=db)


def test_stock_addition_undo_without_money_journal(account):
    _,db,mid,_=account
    original=post(db,mid,TransactionCandidate(transaction_type='stock_added',validation_status='ACCEPTED',
        items=[dict(item_name='Stock',quantity=5,unit='pieces')]),'stock')
    preview=reversal.stage(mid,original.txn_id,'undo-stock',db=db)
    reversal.confirm(mid,preview['candidate_id'],preview['revision'],'confirm-stock',db=db)
    assert ledger.get_inventory(mid,db=db)[0].current_stock==0


def test_expired_undo_rejected(account,monkeypatch):
    _,db,mid,_=account
    original=post(db,mid,sale(),'expires')
    preview=reversal.stage(mid,original.txn_id,'undo-expired',db=db)
    class Future(datetime):
        @classmethod
        def now(cls,tz=None):
            return datetime.now(tz)+timedelta(hours=1)
    monkeypatch.setattr(reversal,'datetime',Future)
    with pytest.raises(ledger.rules.InvalidStateError,match='expired'):
        reversal.confirm(mid,preview['candidate_id'],preview['revision'],'confirm',db=db)


def test_undo_nets_daily_summary(account):
    _,db,mid,_=account
    original=post(db,mid,sale(),'summary')
    preview=reversal.stage(mid,original.txn_id,'undo-summary',db=db)
    reversal.confirm(mid,preview['candidate_id'],preview['revision'],'confirm',db=db)
    summary=ledger.get_daily_summary(mid,db=db)
    assert summary.sales_total==0 and summary.sales_count==0 and summary.cash_received==0


def test_concurrent_undo_confirms_post_once(account):
    _,db,mid,_=account
    original=post(db,mid,sale(),'race')
    preview=reversal.stage(mid,original.txn_id,'undo-race',db=db)
    def confirm(_):
        return reversal.confirm(mid,preview['candidate_id'],preview['revision'],'same-request',db=db)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(confirm,range(2)))
    assert results[0]['transaction_id']==results[1]['transaction_id']
    assert sum(r['idempotent_replay'] for r in results)==1


def test_cancel_undo_never_posts_and_replays(account):
    _,db,mid,_=account
    original=post(db,mid,sale(),'cancel')
    preview=reversal.stage(mid,original.txn_id,'undo-cancel',db=db)
    args=(mid,preview['candidate_id'],preview['revision'],'cancel')
    assert reversal.cancel(*args,db=db)['status']=='CANCELLED'
    assert reversal.cancel(*args,db=db)['status']=='CANCELLED'
    with pytest.raises(ledger.rules.InvalidStateError):
        reversal.confirm(mid,preview['candidate_id'],preview['revision'],'confirm',db=db)
