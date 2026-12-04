"""One-step undo: stage an immutable read-back, then explicitly post compensation."""
from datetime import datetime, timedelta, timezone
from uuid import UUID

from psycopg.types.json import Jsonb

from app.services import postgres_ledger as ledger
from app.services import ledger as rules
from app.services.firestore_projection import enqueue


def _original(conn, merchant_id, tx_id):
    row = conn.execute('SELECT * FROM transactions WHERE merchant_id=%s AND id=%s',
                       (merchant_id, UUID(str(tx_id)))).fetchone()
    if not row or row['intent'] not in ('SALE_INVOICE', 'UDHAAR_COLLECTION', 'PRODUCTION_LOG'):
        raise rules.InvalidStateError('Only a sale, collection or stock addition can be undone')
    return row


def _latest(conn, merchant_id, tx_id):
    latest = conn.execute('''SELECT t.id FROM transactions t WHERE t.merchant_id=%s
        AND t.intent NOT IN ('REVERSAL','OPENING_BALANCE') AND NOT EXISTS
        (SELECT 1 FROM transactions r WHERE r.merchant_id=t.merchant_id AND r.reversal_of_id=t.id)
        ORDER BY t.committed_at DESC,t.id DESC LIMIT 1''', (merchant_id,)).fetchone()
    if not latest or str(latest['id']) != str(tx_id):
        raise rules.InvalidStateError('Undo requires the latest unreversed transaction')


def stage(merchant_id, tx_id, request_id, *, db=None):
    if not request_id.strip() or len(request_id) > 128:
        raise ValueError('A stable undo request ID is required')
    with (db or ledger.get_db()).transaction(merchant_id) as conn:
        merchant = ledger._merchant(conn, merchant_id, merchant_id, True)
        original = _original(conn, merchant_id, tx_id)
        source = ledger._source(conn, merchant, f'undo:{request_id}', 'DASHBOARD')
        existing = conn.execute('SELECT * FROM transaction_candidates WHERE merchant_id=%s AND source_message_id=%s',
                                (merchant_id, source)).fetchone()
        if existing:
            if existing['extracted_snapshot'].get('reversal_of_id') != str(original['id']):
                raise rules.InvalidStateError('Undo request ID was reused for a different transaction')
            return _preview(existing)
        _latest(conn, merchant_id, original['id'])
        snapshot = {'schema_version': '1.1', 'transaction_type': 'reversal',
                    'validation_status': 'ACCEPTED', 'missing_fields': [],
                    'needs_clarification': False, 'requires_review': False,
                    'reversal_of_id': str(original['id']), 'original_intent': original['intent'],
                    'total_amount': str(original['total_amount']),
                    'amount_paid': str(original['amount_paid']), 'credit_amount': str(original['credit_amount']),
                    'currency': original['currency']}
        details = ledger._transaction_read(conn,merchant_id,original)
        snapshot['party_name'] = details['party_name']
        snapshot['items'] = [{k:str(v) if v is not None else None for k,v in item.items()}
                             for item in details['line_items']]
        snapshot['payments'] = [{**p,'amount':str(p['amount'])} for p in details['payments']]
        row = conn.execute('''INSERT INTO transaction_candidates(merchant_id,source_message_id,
            original_extraction,extracted_snapshot,posting_status,originally_needs_review,expires_at)
            VALUES(%s,%s,%s,%s,'PENDING_CONFIRMATION',false,%s) RETURNING *''',
            (merchant_id, source, Jsonb(snapshot), Jsonb(snapshot), datetime.now(timezone.utc)+timedelta(minutes=30))).fetchone()
        return _preview(row)


def _preview(row):
    return {'type': 'reversal.updated', 'candidate_id': str(row['id']), 'revision': row['snapshot_sha256'],
            'status': row['posting_status'], 'candidate': row['extracted_snapshot']}


def confirm(merchant_id, candidate_id, revision, request_id, *, db=None):
    if not request_id.strip() or len(request_id) > 128:
        raise ValueError('A stable confirmation request ID is required')
    with (db or ledger.get_db()).transaction(merchant_id) as conn:
        merchant = ledger._merchant(conn, merchant_id, merchant_id, True)
        candidate = ledger._candidate(conn, merchant_id, candidate_id, True)
        snapshot = candidate['extracted_snapshot']
        if snapshot.get('transaction_type') != 'reversal' or candidate['snapshot_sha256'] != revision:
            raise rules.StaleConfirmationError('Review the exact undo candidate again')
        existing = conn.execute('SELECT * FROM transactions WHERE merchant_id=%s AND candidate_id=%s',
                                (merchant_id, candidate_id)).fetchone()
        if existing:
            return {'status': 'COMMITTED', 'intent': 'REVERSAL', 'transaction_id': str(existing['id']),
                    'reversal_of_id': str(existing['reversal_of_id']), 'idempotent_replay': True}
        if candidate['posting_status'] != 'PENDING_CONFIRMATION' or candidate['expires_at'] <= datetime.now(timezone.utc):
            raise rules.InvalidStateError('Undo candidate expired or is no longer pending')
        original = _original(conn, merchant_id, snapshot['reversal_of_id'])
        _latest(conn, merchant_id, original['id'])
        source = ledger._source(conn, merchant, f'undo-confirm:{request_id}', 'DASHBOARD')
        decision = conn.execute('''INSERT INTO confirmations(merchant_id,candidate_id,source_message_id,
            request_id,action,actor_merchant_id,candidate_revision,expected_snapshot_sha256)
            VALUES(%s,%s,%s,%s,'CONFIRM',%s,%s,%s) RETURNING id''',
            (merchant_id,candidate_id,source,f'undo-confirm:{request_id}',merchant_id,candidate['revision'],revision)).fetchone()['id']
        row = conn.execute('''INSERT INTO transactions(merchant_id,candidate_id,confirmation_id,intent,party_id,
            business_date,currency,subtotal,tax_amount,discount_amount,amount_paid,credit_amount,payment_status,reversal_of_id)
            VALUES(%s,%s,%s,'REVERSAL',%s,%s,%s,%s,%s,%s,%s,%s,'NOT_APPLICABLE',%s) RETURNING id''',
            (merchant_id,candidate_id,decision,original['party_id'],datetime.now(rules.IST).date(),original['currency'],
             original['subtotal'],original['tax_amount'],original['discount_amount'],original['amount_paid'],
             original['credit_amount'],original['id'])).fetchone()
        tx_id = row['id']
        args = (tx_id, merchant_id, original['id'])
        conn.execute('''INSERT INTO inventory_movements(merchant_id,transaction_id,product_id,variant_id,movement_type,quantity_delta)
            SELECT merchant_id,%s,product_id,variant_id,'REVERSAL',-quantity_delta FROM inventory_movements
            WHERE merchant_id=%s AND transaction_id=%s''', args)
        conn.execute('''INSERT INTO party_balance_movements(merchant_id,transaction_id,party_id,balance_type,amount_delta)
            SELECT merchant_id,%s,party_id,balance_type,-amount_delta FROM party_balance_movements
            WHERE merchant_id=%s AND transaction_id=%s''', args)
        conn.execute('''INSERT INTO payments(merchant_id,transaction_id,party_id,direction,method,amount,currency,reference_number)
            SELECT merchant_id,%s,party_id,CASE direction WHEN 'RECEIVED' THEN 'PAID' ELSE 'RECEIVED' END,
            method,amount,currency,reference_number FROM payments WHERE merchant_id=%s AND transaction_id=%s''', args)
        journal = conn.execute('SELECT id FROM journal_entries WHERE merchant_id=%s AND transaction_id=%s',
                               (merchant_id, original['id'])).fetchone()
        if journal:
            jid = conn.execute('INSERT INTO journal_entries(merchant_id,transaction_id,description) VALUES(%s,%s,%s) RETURNING id',
                               (merchant_id,tx_id,f"Undo {original['id']}")).fetchone()['id']
            conn.execute('''INSERT INTO journal_lines(merchant_id,journal_entry_id,account_code,account_name,debit,credit)
                SELECT merchant_id,%s,account_code,account_name,credit,debit FROM journal_lines
                WHERE merchant_id=%s AND journal_entry_id=%s''', (jid,merchant_id,journal['id']))
        conn.execute("UPDATE transaction_candidates SET posting_status='POSTED' WHERE merchant_id=%s AND id=%s",
                     (merchant_id,candidate_id))
        result = {'status': 'COMMITTED', 'intent': 'REVERSAL', 'transaction_id': str(tx_id),
                  'reversal_of_id': str(original['id']), 'idempotent_replay': False}
        enqueue(conn,merchant_id,f'merchants/{merchant_id}/live_previews/{candidate_id}',result)
        enqueue(conn,merchant_id,f'merchants/{merchant_id}/live_previews/{original["candidate_id"]}',
                {'status':'REVERSED','transaction_id':str(original['id']),'reversal_transaction_id':str(tx_id)})
        conn.execute('SET CONSTRAINTS ALL IMMEDIATE')
        return result


def cancel(merchant_id,candidate_id,revision,request_id,*,db=None):
    selected_db = db or ledger.get_db()
    with selected_db.transaction(merchant_id) as conn:
        ledger._merchant(conn,merchant_id,merchant_id)
        row = ledger._candidate(conn,merchant_id,candidate_id)
        if row['extracted_snapshot'].get('transaction_type') != 'reversal':
            raise rules.InvalidStateError('Expected an undo candidate')
    ledger.cancel_candidate(merchant_id,candidate_id,cancelled_by=merchant_id,
        expected_snapshot_sha256=revision,confirmation_request_id=f'undo-cancel:{request_id}',db=selected_db)
    return {'status':'CANCELLED','candidate_id':str(candidate_id)}
