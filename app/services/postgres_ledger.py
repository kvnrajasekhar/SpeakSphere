"""PostgreSQL persistence for the existing canonical ledger plans and API.

Validation, catalog matching, decimal math and journal plans are reused from the
canonical ledger. Only tenant-scoped reads and atomic persistence differ here.
"""

from datetime import datetime, timedelta
from decimal import Decimal
from difflib import SequenceMatcher
from uuid import UUID, uuid4, uuid5, NAMESPACE_URL
from psycopg.types.json import Jsonb
from app.schemas.transaction import TransactionCandidate
from app.services import ledger as rules
from app.services.postgres_db import PostgresDatabase

LedgerError = rules.LedgerError
MerchantNotFoundError = rules.MerchantNotFoundError
CandidateNotFoundError = rules.CandidateNotFoundError
TransactionNotFoundError = rules.TransactionNotFoundError
PostingStatus = rules.PostingStatus
from_minor = rules.from_minor


def get_db():
    return PostgresDatabase()


def _merchant(conn, merchant_id, actor=None, lock=False):
    suffix = " FOR UPDATE" if lock else ""
    row = conn.execute(
        "SELECT * FROM merchants WHERE id=%s AND is_approved" + suffix, (merchant_id,)
    ).fetchone()
    if not row:
        raise MerchantNotFoundError("Approved merchant unavailable")
    if actor is not None and actor not in (str(row["id"]), row["phone_e164"]):
        raise rules.NotAuthorizedError("Actor is not authorized for this merchant")
    return row


def period_credit_limits(merchant):
    """The owner's per-customer limits. .get keeps sales working until the columns are migrated."""
    limits = [("DAILY", merchant.get("daily_credit_limit")), ("MONTHLY", merchant.get("monthly_credit_limit"))]
    return [(period, limit) for period, limit in limits if limit is not None]


def credit_given(conn, merchant_id, day):
    """New credit per customer on this day and in its month so far, without undone sales."""
    rows = conn.execute(
        """SELECT t.party_id,
            coalesce(sum(t.credit_amount) FILTER (WHERE t.business_date=%(day)s::date),0) AS "DAILY",
            sum(t.credit_amount) AS "MONTHLY"
        FROM transactions t
        WHERE t.merchant_id=%(merchant)s AND t.intent='SALE_INVOICE' AND t.party_id IS NOT NULL
          AND t.business_date BETWEEN date_trunc('month',%(day)s::date)::date AND %(day)s::date
          AND NOT EXISTS (SELECT 1 FROM transactions r
              WHERE r.merchant_id=t.merchant_id AND r.reversal_of_id=t.id)
        GROUP BY t.party_id""",
        {"merchant": merchant_id, "day": day},
    ).fetchall()
    return {row["party_id"]: row for row in rows}


def get_credit_limits(merchant_id, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id)
    return {"daily": merchant.get("daily_credit_limit"), "monthly": merchant.get("monthly_credit_limit")}


def set_credit_limits(merchant_id, daily, monthly, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id, merchant_id, True)
        conn.execute(
            "UPDATE merchants SET daily_credit_limit=%s,monthly_credit_limit=%s WHERE id=%s",
            (daily, monthly, merchant_id),
        )
    return {"daily": daily, "monthly": monthly}


def _shop_address(merchant):
    saved = merchant["tax_address"]
    address = saved.get("address") if isinstance(saved, dict) else None
    return address if isinstance(address, str) else None


def get_shop_address(merchant_id, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        return {"address": _shop_address(_merchant(conn, merchant_id))}


def set_shop_address(merchant_id, address, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        saved = _merchant(conn, merchant_id, merchant_id, True)["tax_address"]
        conn.execute(
            "UPDATE merchants SET tax_address=%s WHERE id=%s",
            (Jsonb({**(saved if isinstance(saved, dict) else {}), "address": address}), merchant_id),
        )
    return {"address": address}


def _source(
    conn, merchant, event_id, channel="WHATSAPP", message_type="text", payload=None
):
    row = conn.execute(
        """INSERT INTO workflow_messages
        (merchant_id,sender_phone,actor_merchant_id,source_channel,external_message_id,message_type,source_payload)
        VALUES(%s,%s,%s,%s,%s,%s,%s)
        ON CONFLICT (merchant_id,source_channel,external_message_id) DO NOTHING RETURNING id""",
        (
            merchant["id"],
            merchant["phone_e164"] if channel.upper() == "WHATSAPP" else None,
            merchant["id"] if channel.upper() != "WHATSAPP" else None,
            channel.upper(),
            event_id,
            message_type,
            Jsonb(payload or {}),
        ),
    ).fetchone()
    if row:
        return row["id"]
    return conn.execute(
        "SELECT id FROM workflow_messages WHERE merchant_id=%s AND source_channel=%s AND external_message_id=%s",
        (merchant["id"], channel.upper(), event_id),
    ).fetchone()["id"]


def _candidate(conn, merchant_id, candidate_id, lock=False):
    row = conn.execute(
        "SELECT * FROM transaction_candidates WHERE merchant_id=%s AND id=%s"
        + (" FOR UPDATE" if lock else ""),
        (merchant_id, UUID(str(candidate_id))),
    ).fetchone()
    if not row:
        raise CandidateNotFoundError("Candidate unavailable for this merchant")
    return row


def _candidate_record(row, source=None):
    snapshot = row["extracted_snapshot"]
    return {
        **row,
        "merchant_id": str(row["merchant_id"]),
        "candidate_id": str(row["id"]),
        "source_message_id": source or str(row["source_message_id"]),
        "hold_reasons": snapshot.get("validation_warnings", []),
        "validation_warnings": snapshot.get("validation_warnings", []),
    }


def _staged(row, source, already=False):
    return rules.StagedCandidate(
        candidate_id=str(row["id"]),
        merchant_id=str(row["merchant_id"]),
        source_message_id=source,
        validation_status=row["validation_status"],
        posting_status=row["posting_status"],
        validation_warnings=row["extracted_snapshot"].get("validation_warnings", []),
        already_staged=already,
        expires_at=row["expires_at"],
    )


def _preview(conn, merchant_id, row):
    from app.services.firestore_projection import enqueue
    enqueue(conn, merchant_id, f"merchants/{merchant_id}/live_previews/{row['id']}",
            {'candidate_id': str(row['id']), 'revision': row['snapshot_sha256'],
             'status': row['posting_status'], 'candidate': row['extracted_snapshot']})


def _assessed(candidate, merchant):
    supplied = TransactionCandidate.model_validate(candidate).model_copy(deep=True)
    tx = rules.BusinessValidator.validate_candidate(
        supplied.model_copy(deep=True), merchant.get("business_name")
    )
    tx.validation_status = max(
        supplied.validation_status,
        tx.validation_status,
        key=rules._SEVERITY.__getitem__,
    )
    status, warnings, posting, reasons = rules._assess(tx, merchant)
    tx.validation_status = status
    tx.validation_warnings = list(dict.fromkeys(warnings + reasons))
    tx.requires_review = posting in (PostingStatus.NEEDS_REVIEW, PostingStatus.REJECTED)
    if posting == PostingStatus.PENDING_CONFIRMATION:
        plan = rules._plan_from_snapshot(tx, datetime.now(rules.IST).date())
        if plan.kind != "stock_added":
            tx.total_amount = float(plan.total)
            tx.amount_paid = float(plan.received)
            tx.credit_amount = float(plan.credit)
    return tx, posting


def stage_candidate(
    merchant_id,
    source_message_id,
    candidate,
    *,
    candidate_index=0,
    ttl=timedelta(minutes=30),
    db=None,
    now=None,
    source_channel="WHATSAPP",
    source_payload=None,
    legacy_candidate_id=None,
    **kwargs,
):
    db = db or get_db()
    now = now or datetime.now(rules.IST)
    with db.transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id)
        source = _source(
            conn, merchant, source_message_id, source_channel, payload=source_payload
        )
        cid = uuid5(
            NAMESPACE_URL,
            f"speaksphere:{merchant_id}:{source_channel.lower()}:{source_message_id}:{candidate_index}",
        )
        old = conn.execute(
            "SELECT * FROM transaction_candidates WHERE merchant_id=%s AND id=%s",
            (merchant_id, cid),
        ).fetchone()
        if old:
            return _staged(old, source_message_id, True)
        tx, posting = _assessed(candidate, merchant)
        if posting == PostingStatus.PENDING_CONFIRMATION:
            from app.services.catalog_resolution import bind_catalog
            try:
                tx = bind_catalog(conn, merchant_id, tx)
                tx, posting = _assessed(tx, merchant)
            except rules._Hold as exc:
                tx.validation_status = "NEEDS_REVIEW"
                tx.requires_review = True
                tx.validation_warnings.extend(exc.reasons)
                tx.clarification_question = str(exc)
                tx.needs_clarification = True
                posting = PostingStatus.NEEDS_REVIEW
        if tx.schema_version != "1.1":
            raise rules.ValidationFailedError(["Schema 1.1 is required"])
        row = conn.execute(
            """INSERT INTO transaction_candidates
            (id,merchant_id,source_message_id,candidate_index,original_extraction,extracted_snapshot,posting_status,created_at,expires_at,legacy_firestore_id)
            VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (merchant_id,source_message_id,candidate_index) DO NOTHING RETURNING *""",
            (
                cid,
                merchant_id,
                source,
                candidate_index,
                Jsonb(tx.model_dump(mode="json")),
                Jsonb(tx.model_dump(mode="json")),
                posting.value,
                now,
                now + ttl,
                legacy_candidate_id,
            ),
        ).fetchone()
        row = row or _candidate(conn, merchant_id, cid)
        _preview(conn, merchant_id, row)
        return _staged(row, source_message_id)


def get_candidate_record(merchant_id, candidate_id, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id)
        record = _candidate_record(_candidate(conn, merchant_id, candidate_id))
        if record['posting_status'] == 'PENDING_CONFIRMATION' and record['extracted_snapshot'].get('transaction_type') in ('sale', 'stock_added', 'stock_adjustment'):
            record['stock_warnings'] = stock_warnings(conn, merchant, TransactionCandidate.model_validate(record['extracted_snapshot']))
        return record


def confirmation_holds(merchant_id, candidate_id, *, db=None, now=None):
    """Read-only catalog and stock preflight used before offering WhatsApp Confirm."""
    db = db or get_db()
    now = now or datetime.now(rules.IST)
    with db.transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id)
        candidate = _candidate(conn, merchant_id, candidate_id)
        snap, posting = _assessed(candidate["extracted_snapshot"], merchant)
        if posting != PostingStatus.PENDING_CONFIRMATION:
            return snap.validation_warnings or ["Candidate requires review"]
        try:
            plan = rules._plan_from_snapshot(snap, now.astimezone(rules.IST).date())
            products, _ = _catalog(conn, merchant_id, plan, snapshot=snap, preview=True)
        except (rules._Hold, rules._Reject) as exc:
            return list(exc.reasons)
        if plan.kind != "sale":
            return []
        return _sale_stock_holds(conn, merchant, _inventory_deltas(plan, products))


def list_candidates(merchant_id, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id)
        rows = conn.execute(
            """SELECT * FROM transaction_candidates WHERE merchant_id=%s
            AND posting_status IN ('PENDING_CONFIRMATION','NEEDS_REVIEW') AND expires_at>now()
            ORDER BY created_at DESC LIMIT 30""",
            (merchant_id,),
        ).fetchall()
        result = []
        for row in rows:
            record = _candidate_record(row)
            if row['posting_status'] == 'PENDING_CONFIRMATION' and row['extracted_snapshot'].get('transaction_type') in ('sale', 'stock_added', 'stock_adjustment'):
                record['stock_warnings'] = stock_warnings(conn, merchant, TransactionCandidate.model_validate(row['extracted_snapshot']))
            result.append(record)
        return result


def recent_drafts(merchant_id, *, db=None):
    """The latest drafts in any state, so the voice agent can answer questions about them."""
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        rows = conn.execute(
            """SELECT c.id, c.extracted_snapshot AS snap,
            CASE WHEN EXISTS(SELECT 1 FROM transactions t JOIN transactions r
                    ON r.merchant_id=t.merchant_id AND r.reversal_of_id=t.id
                    WHERE t.merchant_id=c.merchant_id AND t.candidate_id=c.id) THEN 'UNDONE'
                WHEN c.posting_status='POSTED' THEN 'SAVED'
                WHEN c.posting_status NOT IN ('PENDING_CONFIRMATION','NEEDS_REVIEW') THEN c.posting_status
                WHEN c.expires_at<=now() THEN 'EXPIRED' ELSE 'WAITING' END AS status,
            floor(extract(epoch FROM now()-c.created_at)/60)::int AS minutes_ago
            FROM transaction_candidates c
            WHERE c.merchant_id=%s AND c.extracted_snapshot->>'transaction_type'<>'reversal'
            ORDER BY c.created_at DESC LIMIT 5""",
            (merchant_id,),
        ).fetchall()
    return [{'candidate_id': str(row['id']), 'status': row['status'], 'drafted_minutes_ago': row['minutes_ago'],
             'type': row['snap'].get('transaction_type'), 'customer': row['snap'].get('buyer_name'),
             'total': row['snap'].get('total_amount'),
             'items': [{key: item.get(key) for key in ('item_name', 'variant_label', 'quantity', 'unit')}
                       for item in row['snap'].get('items') or []]} for row in rows]


def missing_sale_items(merchant_id, candidate, *, db=None):
    from app.services.catalog_resolution import CatalogClarification, resolve_item
    missing = []
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        for item in candidate.items:
            try:
                row = resolve_item(conn, merchant_id, item, 'sale')
            except CatalogClarification as exc:
                if exc.status == 'ITEM_DETAILS_REQUIRED' and not item.unit:
                    missing.append(item.item_name)
                    continue
                raise
            except rules._Hold as exc:
                if hasattr(exc, 'status'):
                    raise
                raise rules.HeldForReviewError(exc.reasons) from exc
            if row['proposed']:
                missing.append(item.item_name)
    return missing


def create_inventory_item(merchant_id, item_name, unit, standard_selling_price, *,
                          variant_label=None, unit_cost=None, reorder_level=0, db=None):
    from app.schemas.transaction import LineItem
    from app.services.catalog_resolution import resolve_item
    if not item_name.strip() or len(item_name) > 150 or not unit.strip() or len(unit) > 32:
        raise ValueError('Invalid inventory item details')
    item = LineItem(item_name=item_name.strip(), unit=unit.strip(), default_unit_price=standard_selling_price,
                    variant_label=variant_label, unit_cost=unit_cost, reorder_level=reorder_level)
    if item.default_unit_price is None:
        raise ValueError('Default selling price is required')
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id, lock=True)
        try:
            row = resolve_item(conn, merchant_id, item, 'stock_added', create=True)
        except rules._Hold as exc:
            raise rules.HeldForReviewError(exc.reasons) from exc
        return {'product_id': str(row['id']), 'variant_id': str(row['variant_id']), 'unit': row['unit'],
                'variant_label': row['label'], 'default_unit_price': str(row['default_unit_price'])}


def catalog_preflight(merchant_id, candidate, *, db=None):
    from app.services.catalog_resolution import bind_catalog
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id)
        bound = bind_catalog(conn, merchant_id, candidate)
        return bound, stock_warnings(conn, merchant, bound)


def customer_preflight(merchant_id, candidate, *, db=None):
    """The draft with its customer fixed. Raises when the merchant must choose between customers."""
    from app.services.customer_identity import bind_customer
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        return bind_customer(conn, merchant_id, candidate)


def set_party_phone(merchant_id, party_id, phone, *, db=None):
    from app.services.customer_identity import set_phone
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id, merchant_id, True)
        return {"party_id": str(party_id), "phone": set_phone(conn, merchant_id, party_id, phone)}


def _bill_number(text):
    return rules._norm(text).replace(' ', '').replace('_', '')


def _supplier_words(text):
    return ' '.join(w for w in rules._norm(text).split() if w not in
                    {'m', 's', 'ms', 'pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'and', 'the'})


def _same_bills(conn, merchant_id, snapshot):
    """Saved (not undone) and waiting stock drafts for the same supplier bill, oldest first."""
    number, supplier = _bill_number(snapshot.invoice_number), _supplier_words(snapshot.supplier_name)
    if snapshot.catalog_kind != 'supplier_bill' or not number:
        return []
    # shortcut: compares every supplier bill of this merchant, add a stored key when bills reach tens of thousands
    rows = conn.execute(
        """SELECT c.id, c.posting_status='POSTED' AS saved, c.created_at,
            c.extracted_snapshot->>'invoice_number' AS number, c.extracted_snapshot->>'supplier_name' AS supplier,
            c.extracted_snapshot->>'transaction_date' AS bill_date
        FROM transaction_candidates c WHERE c.merchant_id=%s AND c.extracted_snapshot->>'supplier_bill'='true'
        AND ((c.posting_status IN ('PENDING_CONFIRMATION','NEEDS_REVIEW') AND c.expires_at>now())
            OR (c.posting_status='POSTED' AND NOT EXISTS (SELECT 1 FROM transactions t JOIN transactions r
                ON r.merchant_id=t.merchant_id AND r.reversal_of_id=t.id
                WHERE t.merchant_id=c.merchant_id AND t.candidate_id=c.id)))
        ORDER BY c.created_at""", (merchant_id,)).fetchall()

    def same(row):
        other = _supplier_words(row['supplier'])
        if _bill_number(row['number']) != number:
            return False
        # The same printed name can be read slightly differently, so the bill date also counts.
        return supplier == other or bool(snapshot.transaction_date and row['bill_date'] == snapshot.transaction_date
            and (not supplier or not other or SequenceMatcher(None, supplier, other).ratio() >= 0.6))
    return [row for row in rows if same(row)]


def _saved_bill_message(snapshot, row):
    return (f"Bill {snapshot.invoice_number} from {snapshot.supplier_name or 'this supplier'} was already added to stock on "
            f"{row['created_at'].astimezone(rules.IST).date().isoformat()}.")


def check_supplier_bill(merchant_id, snapshot, *, db=None):
    """Whether this bill may be drafted, and any draft of the same bill that is still waiting."""
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id)
        supplier = _supplier_words(snapshot.supplier_name)
        if supplier and supplier == _supplier_words(merchant['business_name']):
            return {'status': 'OWN_BILL', 'message': "The supplier on this bill is the merchant's own shop, so it is a sale bill. "
                    'Ask whether to record a sale, or correct the supplier name.'}
        rows = _same_bills(conn, merchant_id, snapshot)
        for row in rows:
            if row['saved']:
                return {'status': 'DUPLICATE_BILL', 'message': _saved_bill_message(snapshot, row) + ' Nothing was added again.'}
        return {'status': 'OK', 'waiting_candidate_id': str(rows[-1]['id']) if rows else None}


def stock_warnings(conn, merchant, snapshot):
    if snapshot.transaction_type.value not in ('sale', 'stock_added', 'stock_adjustment'):
        return []
    from app.services.catalog_resolution import CatalogClarification, resolve_item
    grouped = {}
    warnings = [{'item_name': '', 'variant_id': f"bill:{row['id']}", 'variant_label': '', 'code': 'DUPLICATE_BILL',
                 'blocked': True, 'message': _saved_bill_message(snapshot, row)}
                for row in _same_bills(conn, merchant['id'], snapshot) if row['saved']]
    for item in snapshot.items:
        if item.quantity is None:
            continue
        try:
            product = resolve_item(conn, str(merchant['id']), item, snapshot.catalog_kind)
        except (CatalogClarification, rules._Hold) as exc:
            warnings.append({
                'item_name': item.item_name,
                'variant_id': item.variant_id,
                'variant_label': item.variant_label,
                'unit': item.unit,
                'code': getattr(exc, 'status', 'REVIEW_REQUIRED'),
                'blocked': True,
                'message': str(exc),
            })
            continue
        key = str(product['variant_id'])
        if key not in grouped:
            row = conn.execute('''SELECT quantity_on_hand FROM variant_inventory_balances
                WHERE merchant_id=%s AND variant_id=%s''', (merchant['id'], key)).fetchone()
            grouped[key] = {'item_name': product['product_name'], 'variant_id': key,
                'variant_label': product['label'], 'unit': product['unit'],
                'available': row['quantity_on_hand'] if row else Decimal(0),
                'requested': Decimal(0), 'reorder_level': product['reorder_level']}
        grouped[key]['requested'] += rules.to_qty(item.quantity)
    for row in grouped.values():
        is_sale = snapshot.transaction_type.value == 'sale'
        row['projected'] = row['available'] - row['requested'] if is_sale else row['available'] + row['requested']
        row['shortfall'] = max(Decimal(0), row['requested'] - row['available']) if is_sale else Decimal(0)
        if row['shortfall'] > 0 or row['projected'] <= row['reorder_level']:
            row['code'] = 'INSUFFICIENT_STOCK' if row['shortfall'] > 0 else 'REORDER_LEVEL'
            row['blocked'] = row['shortfall'] > 0 and merchant['stock_policy'] != 'WARN_ALLOW'
            row['message'] = (f"{row['item_name']} ({row['variant_label']}): available {row['available']} {row['unit']}, "
                f"requested {row['requested']}, shortage {row['shortfall']}." if row['shortfall'] > 0 else
                f"{row['item_name']} ({row['variant_label']}): projected stock {row['projected']} {row['unit']} "
                f"is at or below reorder level {row['reorder_level']}.")
            warnings.append(row)
    return warnings


def review_candidate(
    merchant_id,
    candidate_id,
    *,
    reviewed_by,
    corrected_candidate,
    review_note,
    expected_snapshot_sha256=None,
    db=None,
    now=None,
):
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id, reviewed_by)
        old = _candidate(conn, merchant_id, candidate_id, True)
        if old["posting_status"] not in ("NEEDS_REVIEW", "PENDING_CONFIRMATION"):
            raise rules.InvalidStateError("Candidate is terminal")
        if old["expires_at"] <= (now or datetime.now(rules.IST)):
            raise rules.StaleConfirmationError("Candidate expired")
        if not review_note.strip():
            raise rules.InvalidStateError("Review note required")
        if old["snapshot_sha256"] != expected_snapshot_sha256:
            raise rules.StaleConfirmationError("Candidate revision changed")
        tx, posting = _assessed(corrected_candidate, merchant)
        if posting == PostingStatus.PENDING_CONFIRMATION:
            from app.services.catalog_resolution import bind_catalog
            from app.services.customer_identity import bind_customer
            try:
                tx, posting = _assessed(bind_customer(conn, merchant_id, bind_catalog(conn, merchant_id, tx)), merchant)
            except rules._Hold as exc:
                raise rules.ValidationFailedError(exc.reasons) from exc
        if posting == PostingStatus.REJECTED:
            raise rules.ValidationFailedError(tx.validation_warnings)
        if old["extracted_snapshot"] == tx.model_dump(mode="json"):
            conn.execute(
                "UPDATE transaction_candidates SET posting_status=%s WHERE merchant_id=%s AND id=%s",
                (posting.value, merchant_id, candidate_id),
            )
            updated = _candidate(conn, merchant_id, candidate_id)
            _preview(conn, merchant_id, updated)
            return _staged(
                updated,
                str(old["source_message_id"]),
            )
        row = conn.execute(
            """UPDATE transaction_candidates SET extracted_snapshot=%s,revision=revision+1,
            posting_status=%s,latest_review_note=%s,reviewed_by_phone=%s,reviewed_by_merchant_id=%s
            WHERE merchant_id=%s AND id=%s RETURNING *""",
            (
                Jsonb(tx.model_dump(mode="json")),
                posting.value,
                review_note,
                merchant["phone_e164"] if str(reviewed_by) != str(merchant["id"]) else None,
                merchant["id"] if str(reviewed_by) == str(merchant["id"]) else None,
                merchant_id,
                candidate_id,
            ),
        ).fetchone()
        _preview(conn, merchant_id, row)
        return _staged(row, str(row["source_message_id"]))


def _catalog(conn, merchant_id, plan, *, snapshot, preview=False, ask=False):
    from app.services.catalog_resolution import resolve_item
    resolved = {index: resolve_item(conn, merchant_id, item, snapshot.catalog_kind, create=not preview)
        for index, item in enumerate(snapshot.items)}
    party = None
    if plan.party_name:
        from app.services.customer_identity import customer_for_posting
        party = customer_for_posting(conn, merchant_id, plan, snapshot, preview=preview, ask=ask)
    return resolved, party


def _invoice_item_name(line, product):
    brand = (product.get("label") or line.variant_label or "").strip()
    if brand and brand.casefold() != "unbranded" and brand.casefold() not in line.item_name.casefold():
        return f"{line.item_name} ({brand})"
    return line.item_name


def _inventory_deltas(plan, products):
    deltas = {}
    for index, line in enumerate(plan.lines):
        pid = str(products[index]["variant_id"])
        delta = -line.quantity if plan.kind == "sale" else line.quantity
        deltas[pid] = deltas.get(pid, Decimal(0)) + delta
    return deltas


def _sale_stock_holds(conn, merchant, deltas):
    levels = {
        str(row["variant_id"]): row["quantity_on_hand"]
        for row in conn.execute(
            """SELECT variant_id, sum(quantity_delta) AS quantity_on_hand
            FROM inventory_movements WHERE merchant_id=%s AND variant_id=ANY(%s::uuid[])
            GROUP BY variant_id""",
            (merchant["id"], list(deltas)),
        ).fetchall()
    }
    if merchant["stock_policy"] != "WARN_ALLOW" and any(
        levels.get(pid, Decimal(0)) + delta < 0 for pid, delta in deltas.items()
    ):
        return ["Insufficient stock"]
    return []


def _commit_result(conn, row, replay=False):
    cached = conn.execute(
        "SELECT response_data FROM idempotency_keys WHERE merchant_id=%s AND operation='posting_result' AND request_id=%s",
        (row["merchant_id"], str(row["candidate_id"])),
    ).fetchone()
    if cached:
        return rules.CommitResult.model_validate(
            cached["response_data"]["commit_result"]
        ).model_copy(update={"idempotent_replay": replay})
    balance = None
    if row["party_id"]:
        balance = conn.execute(
            "SELECT udhaar_balance FROM party_balances WHERE merchant_id=%s AND party_id=%s",
            (row["merchant_id"], row["party_id"]),
        ).fetchone()["udhaar_balance"]
    return rules.CommitResult(
        candidate_id=str(row["candidate_id"]),
        txn_id=str(row["id"]),
        merchant_id=str(row["merchant_id"]),
        intent=row["intent"],
        status="COMMITTED",
        total_amount=row["total_amount"],
        received_amount=row["amount_paid"],
        credit_amount=row["credit_amount"],
        party_id=str(row["party_id"]) if row["party_id"] else None,
        party_balance=balance,
        idempotent_replay=replay,
    )


def _confirm_and_commit(
    merchant_id,
    candidate_id,
    *,
    confirmed_by,
    confirmation_request_id=None,
    expected_snapshot_sha256=None,
    db=None,
    now=None,
    legacy_transaction_id=None,
    invoice_number=None,
):
    db = db or get_db()
    now = now or datetime.now(rules.IST)
    request_id = confirmation_request_id or f"confirm:{candidate_id}"
    with db.transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id, confirmed_by, True)
        candidate = _candidate(conn, merchant_id, candidate_id, True)
        decision = conn.execute(
            "SELECT * FROM confirmations WHERE merchant_id=%s AND request_id=%s",
            (merchant_id, request_id),
        ).fetchone()
        if decision and str(decision["candidate_id"]) != str(candidate_id):
            raise rules.IdempotencyConflictError(
                "Confirmation event already belongs to another candidate"
            )
        if expected_snapshot_sha256 is not None and expected_snapshot_sha256 != candidate["snapshot_sha256"]:
            raise rules.StaleConfirmationError("Candidate revision changed")
        existing = conn.execute(
            "SELECT * FROM transactions WHERE merchant_id=%s AND candidate_id=%s",
            (merchant_id, candidate_id),
        ).fetchone()
        if existing:
            return _commit_result(conn, existing, True)
        if (
            candidate["posting_status"] != "PENDING_CONFIRMATION"
            or candidate["expires_at"] <= now
        ):
            raise rules.HeldForReviewError(["Candidate is expired or requires review"])
        snap, posting = _assessed(candidate["extracted_snapshot"], merchant)
        if snap.currency != merchant["currency"]:
            raise rules.HeldForReviewError(
                ["Candidate currency differs from merchant currency"]
            )
        if posting != PostingStatus.PENDING_CONFIRMATION:
            raise rules.HeldForReviewError(snap.validation_warnings)
        try:
            plan = rules._plan_from_snapshot(snap, now.astimezone(rules.IST).date())
            # The merchant row is locked, so two devices cannot save the same bill.
            for bill in _same_bills(conn, merchant_id, snap):
                if bill["saved"]:
                    raise rules._Hold(_saved_bill_message(snap, bill))
            channel = "DASHBOARD" if str(confirmed_by) == str(merchant["id"]) else "WHATSAPP"
            # A WhatsApp confirmation cannot choose between customers, so it keeps the single-name match.
            products, party = _catalog(conn, merchant_id, plan, snapshot=snap, ask=channel == "DASHBOARD")
        except (rules._Hold, rules._Reject) as exc:
            raise rules.HeldForReviewError(exc.reasons) from exc
        deltas = _inventory_deltas(plan, products)
        if plan.kind == "sale":
            holds = _sale_stock_holds(conn, merchant, deltas)
            if holds:
                raise rules.HeldForReviewError(holds)
        balance = Decimal(0)
        if party:
            balance = conn.execute(
                "SELECT udhaar_balance FROM party_balances WHERE merchant_id=%s AND party_id=%s",
                (merchant_id, party["id"]),
            ).fetchone()["udhaar_balance"]
            if plan.kind == "payment_received" and plan.received > balance:
                raise rules.HeldForReviewError(
                    ["Repayment exceeds outstanding receivable"]
                )
        from app.services.owner_approval import enforce
        enforce(conn, merchant_id, candidate, plan, snap, products, party, balance)
        source = _source(conn, merchant, request_id, channel, "interactive_button")
        decision = conn.execute(
            """INSERT INTO confirmations(merchant_id,candidate_id,source_message_id,request_id,
            action,actor_phone,actor_merchant_id,candidate_revision,expected_snapshot_sha256)
            VALUES(%s,%s,%s,%s,'CONFIRM',%s,%s,%s,%s) RETURNING id""",
            (
                merchant_id,
                candidate_id,
                source,
                request_id,
                merchant["phone_e164"] if channel == "WHATSAPP" else None,
                merchant["id"] if channel == "DASHBOARD" else None,
                candidate["revision"],
                candidate["snapshot_sha256"],
            ),
        ).fetchone()["id"]
        subtotal = plan.total - plan.tax + plan.discount
        status = (
            "NOT_APPLICABLE"
            if plan.kind == "stock_added"
            else (
                "PAID"
                if not plan.credit
                else "UNPAID" if not plan.received else "PARTIAL"
            )
        )
        row = conn.execute(
            """INSERT INTO transactions(merchant_id,candidate_id,confirmation_id,intent,party_id,
            business_date,currency,subtotal,tax_amount,discount_amount,amount_paid,credit_amount,payment_status,due_date,legacy_firestore_id)
            VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
            (
                merchant_id,
                candidate_id,
                decision,
                plan.intent.value,
                party["id"] if party else None,
                plan.business_date,
                snap.currency,
                subtotal,
                plan.tax,
                plan.discount,
                plan.received,
                plan.credit,
                status,
                snap.due_date,
                legacy_transaction_id,
            ),
        ).fetchone()
        tid = row["id"]
        for index, line in enumerate(plan.lines):
            p = products[index]
            conn.execute(
                """INSERT INTO transaction_items(merchant_id,transaction_id,product_id,variant_id,item_description,quantity,unit,unit_price)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s)""",
                (
                    merchant_id,
                    tid,
                    p["id"],
                    p["variant_id"],
                    _invoice_item_name(line, p),
                    abs(line.quantity),
                    line.unit or p["unit"],
                    line.unit_price,
                ),
            )
        for pid, delta in deltas.items():
            conn.execute(
                """INSERT INTO inventory_movements(merchant_id,transaction_id,product_id,variant_id,movement_type,quantity_delta)
                VALUES(%s,%s,%s,%s,%s,%s)""",
                (
                    merchant_id,
                    tid,
                    next(p["id"] for p in products.values() if str(p["variant_id"]) == pid),
                    pid,
                    "SALE_DEDUCT" if plan.kind == "sale" else "ADJUSTMENT" if snap.transaction_type.value == "stock_adjustment" else "PRODUCTION_ADD",
                    delta,
                ),
            )
        for account, amount in plan.receipts:
            conn.execute(
                """INSERT INTO payments(merchant_id,transaction_id,party_id,direction,method,amount,currency)
                VALUES(%s,%s,%s,'RECEIVED',%s,%s,%s)""",
                (
                    merchant_id,
                    tid,
                    party["id"] if party else None,
                    {
                        rules.ACC_CASH: "CASH",
                        rules.ACC_UPI: "UPI",
                        rules.ACC_BANK: "BANK_TRANSFER",
                    }[account],
                    amount,
                    snap.currency,
                ),
            )
        party_delta = (
            plan.credit
            if plan.kind == "sale"
            else -plan.received if plan.kind == "payment_received" else Decimal(0)
        )
        if party and party_delta:
            conn.execute(
                """INSERT INTO party_balance_movements(merchant_id,transaction_id,party_id,balance_type,amount_delta)
                VALUES(%s,%s,%s,'RECEIVABLE',%s)""",
                (merchant_id, tid, party["id"], party_delta),
            )
        journal = rules._journal_lines(plan)
        if journal:
            jid = conn.execute(
                "INSERT INTO journal_entries(merchant_id,transaction_id,description) VALUES(%s,%s,%s) RETURNING id",
                (merchant_id, tid, plan.intent.value),
            ).fetchone()["id"]
            for entry in journal:
                conn.execute(
                    """INSERT INTO journal_lines(merchant_id,journal_entry_id,account_code,account_name,debit,credit)
                    VALUES(%s,%s,%s,%s,%s,%s)""",
                    (
                        merchant_id,
                        jid,
                        entry["account"],
                        entry["account"],
                        rules.from_minor(entry["debit_minor"]),
                        rules.from_minor(entry["credit_minor"]),
                    ),
                )
        conn.execute(
            "UPDATE transaction_candidates SET posting_status='POSTED' WHERE merchant_id=%s AND id=%s",
            (merchant_id, candidate_id),
        )
        if plan.kind == "sale" and invoice_number:
            # Imported history keeps its own number. A new sale gets one only when the owner asks for an invoice.
            _insert_invoice(conn, merchant, row, plan.party_name or "Cash customer", invoice_number)
        # Force DB deferred checks before building a successful API result.
        from app.services.firestore_projection import enqueue
        enqueue(conn, merchant_id, f"merchants/{merchant_id}/live_previews/{candidate_id}",
            {"candidate_id": str(candidate_id), "revision": candidate["snapshot_sha256"],
             "status": "COMMITTED", "transaction_id": str(tid), "intent": plan.intent.value})
        conn.execute("SET CONSTRAINTS ALL IMMEDIATE")
        result = _commit_result(conn, row)
        actual_levels = conn.execute(
            "SELECT product_id,quantity_on_hand FROM inventory_balances WHERE merchant_id=%s",
            (merchant_id,),
        ).fetchall()
        payload = {
            "commit_result": result.model_dump(mode="json"),
            "inventory_balance": {
                str(r["product_id"]): str(r["quantity_on_hand"])
                for r in actual_levels
                if any(str(p["id"]) == str(r["product_id"]) for p in products.values())
            },
        }
        conn.execute(
            "INSERT INTO idempotency_keys(merchant_id,operation,request_id,request_hash,response_data) VALUES(%s,'posting_result',%s,%s,%s)",
            (
                merchant_id,
                str(candidate_id),
                candidate["snapshot_sha256"],
                Jsonb(payload),
            ),
        )
        return result


def _insert_invoice(conn, merchant, sale, buyer_name, invoice_number=None):
    """Freeze a saved sale as an invoice. The database then queues its PDF."""
    number = conn.execute(
        "UPDATE merchants SET next_invoice_number=next_invoice_number+1 WHERE id=%s RETURNING invoice_number_prefix,next_invoice_number-1 AS n",
        (merchant["id"],),
    ).fetchone()
    saved = _transaction_read(conn, merchant["id"], sale)
    conn.execute(
        """INSERT INTO invoices(merchant_id,transaction_id,invoice_number,invoice_date,currency,
        merchant_snapshot,buyer_snapshot,items_snapshot,subtotal,tax_amount,discount_amount,total_amount,amount_paid,amount_due)
        VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (
            merchant["id"],
            sale["id"],
            invoice_number or f"{number['invoice_number_prefix']}-{number['n']:06d}",
            sale["business_date"],
            sale["currency"],
            Jsonb({
                "business_name": merchant["business_name"],
                "address": _shop_address(merchant),
                "phone": merchant["phone_e164"],
            }),
            Jsonb({"display_name": buyer_name, "phone": saved["party_phone"]}),
            Jsonb([
                {
                    "name": item["item_name"],
                    "quantity": f"{item['quantity'].normalize():f}",
                    "unit": item["unit"],
                    "unit_price": str(item["unit_price"]),
                    "line_total": str(item["subtotal"]),
                }
                for item in saved["line_items"]
            ]),
            sale["subtotal"],
            sale["tax_amount"],
            sale["discount_amount"],
            sale["total_amount"],
            sale["amount_paid"],
            sale["credit_amount"],
        ),
    )


def create_invoice(merchant_id, txn_id, buyer_name, *, db=None):
    """Number a saved sale once. A repeated request keeps the first number and the first name."""
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id, merchant_id, True)
        sale = conn.execute(
            "SELECT * FROM transactions WHERE merchant_id=%s AND id=%s AND intent='SALE_INVOICE'",
            (merchant_id, UUID(str(txn_id))),
        ).fetchone()
        if not sale:
            raise TransactionNotFoundError("Sale unavailable for this merchant")
        saved = _transaction_read(conn, merchant_id, sale)
        if saved["invoice_number"]:
            return
        if saved["undone"]:
            raise rules.InvalidStateError("An undone sale cannot get an invoice")
        _insert_invoice(conn, merchant, sale, buyer_name)


def confirm_and_commit(merchant_id, candidate_id, **kwargs):
    try:
        return _confirm_and_commit(merchant_id, candidate_id, **kwargs)
    except rules.HeldForReviewError:
        with (kwargs.get("db") or get_db()).transaction(merchant_id) as conn:
            _merchant(conn, merchant_id, kwargs["confirmed_by"], True)
            row = _candidate(conn, merchant_id, candidate_id, True)
            if row["posting_status"] == "PENDING_CONFIRMATION":
                conn.execute(
                    "UPDATE transaction_candidates SET posting_status='NEEDS_REVIEW' WHERE merchant_id=%s AND id=%s",
                    (merchant_id, candidate_id),
                )
        raise


def cancel_candidate(
    merchant_id,
    candidate_id,
    *,
    cancelled_by,
    reason=None,
    confirmation_request_id=None,
    expected_snapshot_sha256=None,
    db=None,
    now=None,
):
    with (db or get_db()).transaction(merchant_id) as conn:
        merchant = _merchant(conn, merchant_id, cancelled_by, True)
        row = _candidate(conn, merchant_id, candidate_id, True)
        if expected_snapshot_sha256 is not None and row["snapshot_sha256"] != expected_snapshot_sha256:
            raise rules.StaleConfirmationError("Candidate revision changed")
        if row["posting_status"] == "CANCELLED":
            return rules.CandidateStatus(
                candidate_id=str(candidate_id),
                merchant_id=merchant_id,
                posting_status="CANCELLED",
            )
        if row["posting_status"] not in ('PENDING_CONFIRMATION', 'NEEDS_REVIEW'):
            raise rules.InvalidStateError('Candidate is terminal')
        event = confirmation_request_id or f"cancel:{candidate_id}"
        channel = "DASHBOARD" if str(cancelled_by) == str(merchant["id"]) else "WHATSAPP"
        source = _source(conn, merchant, event, channel, "interactive_button")
        conn.execute(
            """INSERT INTO confirmations(merchant_id,candidate_id,source_message_id,request_id,action,
            actor_phone,actor_merchant_id,candidate_revision,expected_snapshot_sha256)
            VALUES(%s,%s,%s,%s,'CANCEL',%s,%s,%s,%s)""",
            (
                merchant_id,
                candidate_id,
                source,
                event,
                merchant["phone_e164"] if channel == "WHATSAPP" else None,
                merchant["id"] if channel == "DASHBOARD" else None,
                row["revision"],
                row["snapshot_sha256"],
            ),
        )
        conn.execute(
            "UPDATE transaction_candidates SET posting_status='CANCELLED' WHERE merchant_id=%s AND id=%s",
            (merchant_id, candidate_id),
        )
        _preview(conn, merchant_id, _candidate(conn, merchant_id, candidate_id))
        return rules.CandidateStatus(
            candidate_id=str(candidate_id),
            merchant_id=merchant_id,
            posting_status="CANCELLED",
        )


def _transaction_read(conn, merchant_id, row):
    tid = row["id"]
    items = conn.execute(
        "SELECT * FROM transaction_items WHERE merchant_id=%s AND transaction_id=%s ORDER BY id",
        (merchant_id, tid),
    ).fetchall()
    payments = conn.execute(
        "SELECT * FROM payments WHERE merchant_id=%s AND transaction_id=%s ORDER BY id",
        (merchant_id, tid),
    ).fetchall()
    party = (
        conn.execute(
            "SELECT display_name,phone_e164 FROM parties WHERE merchant_id=%s AND id=%s",
            (merchant_id, row["party_id"]),
        ).fetchone()
        if row["party_id"]
        else None
    )
    source = conn.execute(
        """SELECT w.external_message_id,c.extracted_snapshot->>'buyer_name' AS buyer_name,
        c.extracted_snapshot->>'buyer_phone' AS buyer_phone FROM transaction_candidates c JOIN workflow_messages w
        ON w.merchant_id=c.merchant_id AND w.id=c.source_message_id WHERE c.merchant_id=%s AND c.id=%s""",
        (merchant_id, row["candidate_id"]),
    ).fetchone()
    invoice = conn.execute(
        """SELECT (SELECT invoice_number FROM invoices WHERE merchant_id=%s AND transaction_id=%s) AS number,
        EXISTS(SELECT 1 FROM transactions WHERE merchant_id=%s AND reversal_of_id=%s) AS undone""",
        (merchant_id, tid, merchant_id, tid),
    ).fetchone()
    return {
        "txn_id": str(tid),
        "merchant_id": str(merchant_id),
        "intent": row["intent"],
        "reversal_of_id": str(row['reversal_of_id']) if row['reversal_of_id'] else None,
        "status": "COMMITTED",
        "candidate_id": str(row["candidate_id"]),
        "source_message_id": source["external_message_id"],
        "business_date": row["business_date"].isoformat(),
        "currency": row["currency"],
        "total_amount": row["total_amount"],
        "total_minor": rules.to_minor(row["total_amount"]),
        "received_minor": rules.to_minor(row["amount_paid"]),
        "credit_minor": rules.to_minor(row["credit_amount"]),
        "tax_minor": rules.to_minor(row["tax_amount"]),
        "discount_minor": rules.to_minor(row["discount_amount"]),
        "invoice_number": invoice["number"],
        "undone": invoice["undone"],
        "party_name": party["display_name"] if party else source["buyer_name"] or "Cash customer",
        "party_phone": party["phone_e164"] if party else source["buyer_phone"],
        "party_id": str(row["party_id"]) if row["party_id"] else None,
        "committed_at": row["committed_at"],
        "line_items": [
            {
                "sku_id": str(i["product_id"]),
                "variant_id": str(i['variant_id']) if i['variant_id'] else None,
                "item_name": i["item_description"],
                "quantity": i["quantity"],
                "unit": i["unit"],
                "unit_price": i["unit_price"],
                "subtotal": i["line_total"],
            }
            for i in items
        ],
        "payments": [
            {"method": p["method"], "amount": p["amount"], "direction":p['direction'], "status": "SETTLED"}
            for p in payments
        ],
    }


def get_transaction(merchant_id, txn_id, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        row = conn.execute(
            "SELECT * FROM transactions WHERE merchant_id=%s AND id=%s",
            (merchant_id, UUID(str(txn_id))),
        ).fetchone()
        if not row:
            raise TransactionNotFoundError("Transaction unavailable for this merchant")
        return _transaction_read(conn, merchant_id, row)


def list_transactions(merchant_id, *, intent=None, limit=25, offset=0, search=None, db=None):
    q = f"%{search.strip()}%" if search and search.strip() else None
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        rows = conn.execute(
            """SELECT t.* FROM transactions t WHERE t.merchant_id=%s AND t.intent<>'OPENING_BALANCE'
            AND (%s::text IS NULL OR t.intent=%s)
            AND (%s::text IS NULL OR t.intent ILIKE %s OR t.business_date::text ILIKE %s
                OR EXISTS (SELECT 1 FROM parties p WHERE p.merchant_id=t.merchant_id AND p.id=t.party_id AND p.display_name ILIKE %s)
                OR EXISTS (SELECT 1 FROM transaction_items ti WHERE ti.merchant_id=t.merchant_id AND ti.transaction_id=t.id AND ti.item_description ILIKE %s))
            ORDER BY t.committed_at DESC LIMIT %s OFFSET %s""",
            (merchant_id, intent, intent, q, q, q, q, q, limit, offset),
        ).fetchall()
        return [_transaction_read(conn, merchant_id, r) for r in rows]


def _inventory_row(row):
    from hashlib import sha256
    import json
    from app.services.catalog_resolution import variant_label
    fields = dict(sku_id=str(row['product_id']), variant_id=str(row['id']),
        item_name=row['product_name'], variant_label=variant_label(row), unit=row['unit'],
        current_stock=row['quantity_on_hand'], default_unit_price=row['default_unit_price'],
        unit_cost=row['unit_cost'], reorder_level=row['reorder_level'])
    revision = sha256(json.dumps(fields, sort_keys=True, default=str).encode()).hexdigest()
    return rules.InventoryStock(**fields, revision=revision,
        below_reorder_level=row['quantity_on_hand'] <= row['reorder_level'])


def _inventory_rows(conn, merchant_id, variant_id=None):
    return conn.execute('''SELECT v.*,p.product_name,b.quantity_on_hand
        FROM product_variants v JOIN products p ON p.merchant_id=v.merchant_id AND p.id=v.product_id
        JOIN variant_inventory_balances b ON b.merchant_id=v.merchant_id AND b.variant_id=v.id
        WHERE v.merchant_id=%s AND v.is_active AND p.is_active
        AND (v.default_unit_price IS NOT NULL OR b.quantity_on_hand<>0)
        AND (%s::uuid IS NULL OR v.id=%s::uuid) ORDER BY p.product_name,v.label''',
        (merchant_id, variant_id, variant_id)).fetchall()


def get_inventory(merchant_id, sku_id=None, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        return [_inventory_row(row) for row in _inventory_rows(conn, merchant_id)
                if sku_id is None or str(row['product_id']) == sku_id or str(row['id']) == sku_id]


def list_parties(merchant_id, *, db=None):
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        rows = conn.execute(
            """SELECT p.*,b.udhaar_balance FROM parties p JOIN party_balances b
            ON b.merchant_id=p.merchant_id AND b.party_id=p.id WHERE p.merchant_id=%s ORDER BY p.id""",
            (merchant_id,),
        ).fetchall()
        return [
            {
                "party_id": str(r["id"]),
                "display_name": r["display_name"],
                "phone": r["phone_e164"],
                "current_udhaar_balance": r["udhaar_balance"],
                "credit_limit": r["credit_limit"],
            }
            for r in rows
        ]


def get_party_balance(merchant_id, party_id, *, db=None):
    rows = list_parties(merchant_id, db=db)
    row = next((r for r in rows if r["party_id"] == party_id), None)
    if not row:
        raise rules.PartyNotFoundError("Party unavailable")
    limit = row["credit_limit"] or Decimal(0)
    return rules.PartyBalance(
        party_id=party_id,
        display_name=row["display_name"],
        outstanding=row["current_udhaar_balance"],
        credit_limit=limit,
        available_credit=limit - row["current_udhaar_balance"],
    )


def get_daily_summary(merchant_id, business_date=None, *, db=None):
    day = business_date or datetime.now(rules.IST).date().isoformat()
    with (db or get_db()).transaction(merchant_id) as conn:
        _merchant(conn, merchant_id)
        txs = conn.execute(
            """SELECT t.*,coalesce(o.intent,t.intent) AS effective_intent,
            CASE WHEN t.intent='REVERSAL' THEN -1 ELSE 1 END AS sign
            FROM transactions t LEFT JOIN transactions o ON o.merchant_id=t.merchant_id AND o.id=t.reversal_of_id
            WHERE t.merchant_id=%s AND t.business_date=%s""",
            (merchant_id, day),
        ).fetchall()
        receipts = conn.execute(
            """SELECT p.method,sum(CASE p.direction WHEN 'RECEIVED' THEN p.amount ELSE -p.amount END) AS total FROM payments p JOIN transactions t
            ON t.merchant_id=p.merchant_id AND t.id=p.transaction_id WHERE t.merchant_id=%s AND t.business_date=%s
            GROUP BY p.method""",
            (merchant_id, day),
        ).fetchall()
        amounts = {r["method"]: r["total"] for r in receipts}
        outstanding = conn.execute(
            "SELECT coalesce(sum(udhaar_balance),0) AS n FROM party_balances WHERE merchant_id=%s",
            (merchant_id,),
        ).fetchone()["n"]
        produced = conn.execute(
            """SELECT coalesce(sum(m.quantity_delta),0) AS n FROM inventory_movements m JOIN transactions t
            ON t.merchant_id=m.merchant_id AND t.id=m.transaction_id WHERE t.merchant_id=%s AND t.business_date=%s
            AND (t.intent='PRODUCTION_LOG' OR (t.intent='REVERSAL' AND EXISTS(SELECT 1 FROM transactions o
                WHERE o.merchant_id=t.merchant_id AND o.id=t.reversal_of_id AND o.intent='PRODUCTION_LOG')))""",
            (merchant_id, day),
        ).fetchone()["n"]
        sales = [t for t in txs if t['effective_intent'] == 'SALE_INVOICE']
        return rules.DailySummary(
            merchant_id=merchant_id,
            business_date=day,
            transaction_count=sum(t["intent"] != "OPENING_BALANCE" for t in txs),
            sales_count=sum(t['sign'] for t in sales),
            sales_total=sum((t['sign']*t["total_amount"] for t in sales), Decimal(0)),
            cash_received=amounts.get("CASH", 0),
            upi_received=amounts.get("UPI", 0),
            bank_received=amounts.get("BANK_TRANSFER", 0),
            credit_extended=sum((t['sign']*t["credit_amount"] for t in sales), Decimal(0)),
            collections_total=sum(
                (t['sign']*t["amount_paid"] for t in txs if t['effective_intent'] == 'UDHAAR_COLLECTION'),
                Decimal(0),
            ),
            units_produced=produced,
            total_receivables_outstanding=outstanding,
        )
