"""Outbox survives delivery failure and retries without losing tenant isolation."""
from uuid import uuid4
from tests.test_identity_postgres import account
from app.services import firestore_projection as projection
from scripts import drain_outboxes


def test_failed_projection_remains_pending_then_recovers(account,monkeypatch):
    _,db,mid,_=account
    path=f'merchants/{mid}/live_previews/test'
    with db.transaction(mid) as conn:
        projection.enqueue(conn,mid,path,{'status':'COMMITTED'})
        projection.enqueue(conn,mid,path,{'status':'COMMITTED'})
        projection.enqueue(conn,mid,path,{'status':'REVERSED'})
    def offline(*args):
        raise ConnectionError('offline')
    monkeypatch.setattr(projection,'publish',offline)
    assert projection.retry(mid,db=db,client=object())=={'delivered':0,'pending':True}
    with db.transaction(mid) as conn:
        rows=conn.execute('SELECT * FROM projection_outbox ORDER BY sequence').fetchall()
        assert len(rows)==2 and rows[0]['attempts']==1 and rows[0]['delivered_at'] is None
    delivered=[]
    monkeypatch.setattr(projection,'publish',lambda client,row:delivered.append(row['payload']))
    assert projection.retry(mid,db=db,client=object(),limit=1)=={'delivered':1,'pending':True}
    assert projection.retry(mid,db=db,client=object())=={'delivered':1,'pending':False}
    assert projection.retry(mid,db=db,client=object())=={'delivered':0,'pending':False}
    assert delivered==[{'status':'COMMITTED'},{'status':'REVERSED'}]


def test_multi_tenant_discovery_and_rls_isolation(account,monkeypatch):
    monkeypatch.setattr(drain_outboxes, 'claim_and_process_invoices',
                        lambda *args, **kwargs: {'processed': 0, 'pending': False})
    _,db,mid_a,_=account
    mid_b=str(uuid4())
    with db.transaction(mid_b) as conn:
        conn.execute(
            "INSERT INTO merchants(id,google_sub,business_name,is_approved) VALUES(%s,%s,'Second Shop',true)",
            (mid_b,f'sub-{mid_b}'),
        )
        projection.enqueue(conn,mid_b,f'merchants/{mid_b}/live_previews/test',{'status':'COMMITTED'})
    with db.transaction(mid_a) as conn:
        projection.enqueue(conn,mid_a,f'merchants/{mid_a}/live_previews/test',{'status':'COMMITTED'})
        assert conn.execute('SELECT * FROM projection_outbox').fetchall()[0]['merchant_id']
        assert len(conn.execute('SELECT * FROM projection_outbox').fetchall())==1

    discovered=drain_outboxes.discover_pending_merchants(1000,db=db)
    assert mid_a in discovered and mid_b in discovered

    delivered=[]
    monkeypatch.setattr(projection,'publish',lambda client,row:delivered.append(str(row['merchant_id'])))
    result=drain_outboxes.drain_all(max_merchants=1000,limit=100,db=db,client=object())
    assert result['merchants_seen']>=2
    assert result['failed_merchants']==0
    assert result['pending'] is False
    assert mid_a in delivered and mid_b in delivered
