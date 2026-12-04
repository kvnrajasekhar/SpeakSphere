"""Authenticated workflow contracts and durable reconnect recovery."""
from fastapi import FastAPI
from fastapi.testclient import TestClient
from tests.test_identity_postgres import account
from tests.test_variant_catalog import sale, post
from app.core import security
from app.api.v1.workflow_endpoints import router
from app.services import confirmation
from app.services.postgres_confirmation_adapter import PostgresLedgerAdapter


def test_reversal_http_requires_exact_revision_and_explicit_read_back(account,monkeypatch):
    client,db,mid,_=account
    monkeypatch.setattr(confirmation,'_service',confirmation.ConfirmationService(PostgresLedgerAdapter(db)))
    original=post(db,mid,sale(),'http-sale')
    app=FastAPI()
    security.install_security(app)
    app.include_router(router,prefix='/api/v1')
    api=TestClient(app)
    api.cookies.update(client.cookies)
    body={'transaction_id':original.txn_id,'request_id':'undo-request'}
    assert api.post('/api/v1/workflow/reversals',json=body).status_code==403
    api.headers.update(client.headers)
    response=api.post('/api/v1/workflow/reversals',json=body)
    assert response.status_code==200,response.text
    preview=response.json()
    recovery=api.get('/api/v1/workflow/recovery').json()
    assert recovery['candidates'][0]['candidate_id']==preview['candidate_id']
    assert recovery['transactions'][0]['txn_id']==original.txn_id
    confirm={'candidate_id':preview['candidate_id'],'revision':preview['revision'],'request_id':'confirm'}
    assert api.post('/api/v1/workflow/reversals/confirmations',json=confirm).status_code==422
    confirm['confirm_read_back']=True
    stale={**confirm,'revision':'0'*64}
    assert api.post('/api/v1/workflow/reversals/confirmations',json=stale).status_code==409
    response=api.post('/api/v1/workflow/reversals/confirmations',json=confirm)
    assert response.status_code==200,response.text
    replay=api.post('/api/v1/workflow/reversals/confirmations',json=confirm).json()
    assert replay['transaction_id']==response.json()['transaction_id'] and replay['idempotent_replay']
    assert api.get('/api/v1/workflow/recovery').json()['candidates']==[]
