"""Outbox survives delivery failure and retries without losing tenant isolation."""
from tests.test_identity_postgres import account
from app.services import firestore_projection as projection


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
