"""Durable, tenant-scoped Firestore projections. SQL commit never depends on Firestore."""
import hashlib
import json
from psycopg.types.json import Jsonb
from config import settings


def enqueue(conn, merchant_id, path, payload):
    encoded=json.dumps(payload,sort_keys=True,default=str)
    conn.execute('''INSERT INTO projection_outbox(merchant_id,document_path,payload,payload_digest)
        VALUES(%s,%s,%s,%s) ON CONFLICT(merchant_id,document_path,payload_digest) DO NOTHING''',
        (merchant_id,path,Jsonb(json.loads(encoded)),hashlib.sha256(encoded.encode()).hexdigest()))


def publish(client, row):
    from google.cloud import firestore
    ref=client.document(row['document_path'])
    @firestore.transactional
    def apply(transaction):
        current=ref.get(transaction=transaction,timeout=5)
        if current.exists and (current.to_dict() or {}).get('projection_sequence',0)>=row['sequence']:
            return
        transaction.set(ref,{**row['payload'],'projection_sequence':row['sequence'],'merchant_id':str(row['merchant_id'])})
    apply(client.transaction(max_attempts=2))


def retry(merchant_id, *, db=None, client=None, limit=10):
    from app.services.postgres_db import PostgresDatabase
    db=db or PostgresDatabase()
    delivered=0
    for _ in range(limit):
        with db.transaction(merchant_id) as conn:
            row=conn.execute('''SELECT * FROM projection_outbox WHERE merchant_id=%s AND delivered_at IS NULL
                ORDER BY sequence LIMIT 1 FOR UPDATE SKIP LOCKED''',(merchant_id,)).fetchone()
            if not row: break
            conn.execute('UPDATE projection_outbox SET attempts=attempts+1 WHERE sequence=%s',(row['sequence'],))
            try:
                if client is None:
                    from google.cloud import firestore
                    client=firestore.Client(project=settings.GCP_PROJECT_ID,database=settings.FIRESTORE_DATABASE)
                publish(client,row)
            except Exception:
                # Persist the attempt; the durable job remains pending for a later retry.
                return {'delivered':delivered,'pending':True}
            conn.execute('UPDATE projection_outbox SET delivered_at=now() WHERE sequence=%s',(row['sequence'],))
            delivered+=1
    with db.transaction(merchant_id) as conn:
        pending = conn.execute('''SELECT EXISTS(SELECT 1 FROM projection_outbox
            WHERE merchant_id=%s AND delivered_at IS NULL) AS pending''', (merchant_id,)).fetchone()['pending']
    return {'delivered':delivered,'pending':pending}
