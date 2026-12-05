import json
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from app.services import firestore_projection, invoice_worker
from scripts import drain_outboxes


def test_scheduled_drain_attempts_both_outboxes_when_one_fails(monkeypatch):
    calls = []

    def broken_projection(merchant_id, *, limit):
        calls.append("projection")
        raise RuntimeError("Firestore unavailable")

    def invoice(merchant_id, *, limit):
        calls.append("invoice")
        return {"processed": 1, "failed": 0, "pending": False}

    monkeypatch.setattr(drain_outboxes, "retry", broken_projection)
    monkeypatch.setattr(drain_outboxes, "claim_and_process_invoices", invoice)
    result = drain_outboxes.drain("merchant", 5)
    assert calls == ["projection", "invoice"]
    assert result["projections"] == {"error": "RuntimeError"}
    assert result["invoices"]["processed"] == 1


class _Rows:
    def __init__(self, value=None):
        self.value = value

    def fetchone(self):
        return self.value

    def fetchall(self):
        return self.value


class _ClaimDb:
    def __init__(self):
        self.status = "PENDING"
        self.attempt = 0
        self.artifact_status = "PENDING"

    @contextmanager
    def transaction(self, merchant_id):
        yield self

    def execute(self, sql, params):
        if "SELECT e.id AS event_id" in sql:
            return _Rows([{
                "event_id": "event", "invoice_id": "invoice",
                "transaction_id": "transaction", "attempt_count": self.attempt,
            }] if self.status == "PENDING" else [])
        if "SET status = 'PROCESSING'" in sql:
            self.status = "PROCESSING"
            self.attempt = params[0]
        elif "SET generation_status = 'GENERATING'" in sql:
            self.artifact_status = "GENERATING"
        elif "SET status = 'DONE'" in sql:
            if self.status == "PROCESSING" and self.attempt == params[-1]:
                self.status = "DONE"
                return _Rows({"id": "event"})
            return _Rows()
        elif "SET status = 'FAILED'" in sql:
            if self.status == "PROCESSING" and self.attempt == params[-1]:
                self.status = "FAILED"
                return _Rows({"id": "event"})
            return _Rows()
        elif "INSERT INTO invoice_artifacts" in sql:
            self.artifact_status = "GENERATED"
        elif "SET generation_status = 'FAILED'" in sql:
            self.artifact_status = "FAILED"
        elif "SELECT EXISTS(" in sql:
            return _Rows({"has_pending": self.status != "DONE"})
        return _Rows()


def test_expired_invoice_claim_cannot_complete_after_reclaim(monkeypatch):
    db = _ClaimDb()
    monkeypatch.setattr(invoice_worker.ledger, "_merchant", lambda conn, mid: None)
    monkeypatch.setattr(invoice_worker, "PostgresInvoiceRepository", lambda db: SimpleNamespace(
        get_committed_sale=lambda mid, tx: SimpleNamespace(model_dump=lambda: {})
    ))
    monkeypatch.setattr(invoice_worker.CommittedSale, "model_validate", lambda data: data)
    monkeypatch.setattr(invoice_worker, "render_invoice", lambda sale: b"%PDF-test")

    class ReclaimingStore:
        def put_if_absent(self, key, content):
            db.attempt += 1

    result = invoice_worker.claim_and_process_invoices("merchant", db=db, store=ReclaimingStore())
    assert result == {"processed": 0, "failed": 0, "pending": True}
    assert db.status == "PROCESSING"
    assert db.artifact_status == "GENERATING"


def test_invoice_upload_failure_keeps_event_retryable(monkeypatch):
    db = _ClaimDb()
    monkeypatch.setattr(invoice_worker.ledger, "_merchant", lambda conn, mid: None)
    monkeypatch.setattr(invoice_worker, "PostgresInvoiceRepository", lambda db: SimpleNamespace(
        get_committed_sale=lambda mid, tx: SimpleNamespace(model_dump=lambda: {})
    ))
    monkeypatch.setattr(invoice_worker.CommittedSale, "model_validate", lambda data: data)
    monkeypatch.setattr(invoice_worker, "render_invoice", lambda sale: b"%PDF-test")

    class FailedStore:
        def put_if_absent(self, key, content):
            raise OSError("storage unavailable")

    result = invoice_worker.claim_and_process_invoices("merchant", db=db, store=FailedStore())
    assert result == {"processed": 0, "failed": 1, "pending": True}
    assert db.status == "FAILED"
    assert db.artifact_status == "FAILED"


class _TenantConn:
    def __init__(self, db, merchant_id):
        self.db = db
        self.merchant_id = merchant_id

    def execute(self, sql, params=()):
        now = datetime.now(timezone.utc)
        if self.merchant_id is None:
            if "discover_pending_outbox_merchants" in sql:
                limit = int(params[0])
                pending_ids = []
                for mid in sorted(self.db.merchants):
                    if not self.db.merchants[mid]["is_approved"]:
                        continue
                    has_inv = any(
                        e["merchant_id"] == mid
                        and e["event_type"] == "INVOICE_PDF_REQUESTED"
                        and e["available_at"] <= now
                        and (
                            e["status"] in ("PENDING", "FAILED")
                            or (e["status"] == "PROCESSING" and (e["lease_until"] is None or e["lease_until"] < now))
                        )
                        for e in self.db.committed_events
                    )
                    has_proj = any(
                        p["merchant_id"] == mid and p["delivered_at"] is None
                        for p in self.db.projection_outbox
                    )
                    if has_inv or has_proj:
                        pending_ids.append({"merchant_id": mid})
                return _Rows(pending_ids[:limit])
            raise AssertionError(f"Unexpected unscoped SQL: {sql}")

        mid = self.merchant_id
        if "FROM merchants WHERE id=%s AND is_approved" in sql:
            m = self.db.merchants.get(params[0])
            if m and m["id"] == mid and m["is_approved"]:
                return _Rows(m)
            return _Rows(None)
        if "FROM projection_outbox" in sql and "FOR UPDATE SKIP LOCKED" in sql:
            rows = [
                p for p in self.db.projection_outbox
                if p["merchant_id"] == mid and p["delivered_at"] is None
            ]
            rows.sort(key=lambda r: r["sequence"])
            return _Rows(rows[0] if rows else None)
        if "UPDATE projection_outbox SET attempts=attempts+1" in sql:
            for p in self.db.projection_outbox:
                if p["merchant_id"] == mid and p["sequence"] == params[0]:
                    p["attempts"] += 1
            return _Rows()
        if "UPDATE projection_outbox SET delivered_at=now()" in sql:
            for p in self.db.projection_outbox:
                if p["merchant_id"] == mid and p["sequence"] == params[0]:
                    p["delivered_at"] = now
            return _Rows()
        if "FROM projection_outbox" in sql and "SELECT EXISTS" in sql:
            has_pending = any(
                p["merchant_id"] == mid and p["delivered_at"] is None
                for p in self.db.projection_outbox
            )
            return _Rows({"pending": has_pending})
        if "SELECT e.id AS event_id" in sql:
            limit = int(params[1])
            due = [
                {
                    "event_id": e["id"],
                    "invoice_id": e["invoice_id"],
                    "transaction_id": e["transaction_id"],
                    "attempt_count": e["attempt_count"],
                }
                for e in self.db.committed_events
                if e["merchant_id"] == mid
                and e["merchant_id"] == params[0]
                and e["event_type"] == "INVOICE_PDF_REQUESTED"
                and e["available_at"] <= now
                and (
                    e["status"] in ("PENDING", "FAILED")
                    or (e["status"] == "PROCESSING" and (e["lease_until"] is None or e["lease_until"] < now))
                )
            ]
            return _Rows(due[:limit])
        if "SET status = 'PROCESSING'" in sql:
            next_attempt, lease_secs, target_mid, event_id = params
            for e in self.db.committed_events:
                if e["merchant_id"] == mid and e["merchant_id"] == target_mid and e["id"] == event_id:
                    e["status"] = "PROCESSING"
                    e["attempt_count"] = next_attempt
                    e["lease_until"] = now + timedelta(seconds=lease_secs)
            return _Rows()
        if "SET generation_status = 'GENERATING'" in sql:
            _, target_mid, invoice_id, tpl = params
            art = self.db.invoice_artifacts.get((mid, invoice_id, tpl))
            if art and mid == target_mid:
                art["generation_status"] = "GENERATING"
                art["attempt_count"] += 1
            return _Rows()
        if "SET status = 'DONE'" in sql:
            target_mid, event_id, expected_attempt = params
            for e in self.db.committed_events:
                if (
                    e["merchant_id"] == mid
                    and e["merchant_id"] == target_mid
                    and e["id"] == event_id
                    and e["status"] == "PROCESSING"
                    and e["attempt_count"] == expected_attempt
                ):
                    e["status"] = "DONE"
                    e["lease_until"] = None
                    return _Rows({"id": e["id"]})
            return _Rows(None)
        if "INSERT INTO invoice_artifacts" in sql:
            target_mid, invoice_id, tpl, key, digest = params
            if target_mid == mid:
                self.db.invoice_artifacts[(mid, invoice_id, tpl)] = {
                    "merchant_id": mid,
                    "invoice_id": invoice_id,
                    "template_version": tpl,
                    "generation_status": "GENERATED",
                    "storage_key": key,
                    "sha256_hash": digest,
                    "generated_at": now,
                    "safe_error_code": None,
                }
            return _Rows()
        if "SET status = 'FAILED'" in sql:
            backoff, error_code, target_mid, event_id, expected_attempt = params
            for e in self.db.committed_events:
                if (
                    e["merchant_id"] == mid
                    and e["merchant_id"] == target_mid
                    and e["id"] == event_id
                    and e["status"] == "PROCESSING"
                    and e["attempt_count"] == expected_attempt
                ):
                    e["status"] = "FAILED"
                    e["available_at"] = now + timedelta(seconds=backoff)
                    e["lease_until"] = None
                    e["last_error_code"] = error_code
                    return _Rows({"id": e["id"]})
            return _Rows(None)
        if "SET generation_status = 'FAILED'" in sql:
            error_code, target_mid, invoice_id, tpl = params
            art = self.db.invoice_artifacts.get((mid, invoice_id, tpl))
            if art and mid == target_mid:
                art["generation_status"] = "FAILED"
                art["safe_error_code"] = error_code
            return _Rows()
        if "FROM committed_events" in sql and "SELECT EXISTS" in sql:
            has_pending = any(
                e["merchant_id"] == mid
                and e["merchant_id"] == params[0]
                and e["event_type"] == "INVOICE_PDF_REQUESTED"
                and e["status"] in ("PENDING", "FAILED", "PROCESSING")
                for e in self.db.committed_events
            )
            return _Rows({"has_pending": has_pending})
        if "FROM invoices i" in sql and "i.transaction_id = %s" in sql:
            _, target_mid, tx_id = params
            inv = next(
                (i for i in self.db.invoices if i["merchant_id"] == mid and i["merchant_id"] == target_mid and i["transaction_id"] == tx_id),
                None,
            )
            if not inv:
                return _Rows(None)
            art = self.db.invoice_artifacts.get((mid, inv["id"], "basic_v1"), {})
            return _Rows({
                "invoice_id": inv["id"],
                "transaction_id": inv["transaction_id"],
                "invoice_number": inv["invoice_number"],
                "invoice_date": inv["invoice_date"],
                "currency": inv["currency"],
                "total_amount": inv["total_amount"],
                "generation_status": art.get("generation_status", "PENDING"),
                "storage_key": art.get("storage_key"),
                "sha256_hash": art.get("sha256_hash"),
                "generated_at": art.get("generated_at"),
                "safe_error_code": art.get("safe_error_code"),
            })
        raise AssertionError(f"Unhandled SQL in fake DB: {sql}")


class _MultiTenantFakeDb:
    def __init__(self):
        self.merchants = {}
        self.committed_events = []
        self.invoice_artifacts = {}
        self.projection_outbox = []
        self.invoices = []
        self.transaction_log = []
        self._seq = 0

    def add_merchant(self, merchant_id: str, approved: bool = True):
        self.merchants[merchant_id] = {"id": merchant_id, "is_approved": approved}

    def add_invoice_event(self, merchant_id: str, status: str = "PENDING"):
        inv_id = str(uuid4())
        tx_id = str(uuid4())
        self.invoices.append({
            "id": inv_id,
            "merchant_id": merchant_id,
            "transaction_id": tx_id,
            "invoice_number": f"INV-{len(self.invoices) + 1}",
            "invoice_date": None,
            "currency": "INR",
            "total_amount": 100.0,
        })
        self.invoice_artifacts[(merchant_id, inv_id, "basic_v1")] = {
            "merchant_id": merchant_id,
            "invoice_id": inv_id,
            "template_version": "basic_v1",
            "generation_status": "GENERATED" if status == "DONE" else "PENDING",
            "storage_key": None,
            "sha256_hash": None,
            "generated_at": None,
            "safe_error_code": None,
            "attempt_count": 0,
        }
        self.committed_events.append({
            "id": str(uuid4()),
            "merchant_id": merchant_id,
            "invoice_id": inv_id,
            "transaction_id": tx_id,
            "event_type": "INVOICE_PDF_REQUESTED",
            "status": status,
            "attempt_count": 0,
            "available_at": datetime.now(timezone.utc) - timedelta(seconds=1),
            "lease_until": None,
            "last_error_code": None,
        })
        return tx_id

    def add_projection(self, merchant_id: str, payload: dict, delivered: bool = False):
        self._seq += 1
        self.projection_outbox.append({
            "sequence": self._seq,
            "merchant_id": merchant_id,
            "document_path": f"merchants/{merchant_id}/live_previews/latest",
            "payload": payload,
            "delivered_at": datetime.now(timezone.utc) if delivered else None,
            "attempts": 0,
        })

    @contextmanager
    def read_only(self):
        yield _TenantConn(self, None)

    @contextmanager
    def transaction(self, merchant_id):
        tenant = str(UUID(str(merchant_id)))
        self.transaction_log.append(tenant)
        yield _TenantConn(self, tenant)


class _RecordingStore:
    def __init__(self):
        self.objects = {}

    def put_if_absent(self, key, content):
        self.objects.setdefault(key, content)
        return key


def test_two_merchants_discovered_and_processed_with_isolated_transactions(monkeypatch):
    m_a, m_b = str(uuid4()), str(uuid4())
    db = _MultiTenantFakeDb()
    db.add_merchant(m_a)
    db.add_merchant(m_b)
    db.add_invoice_event(m_a)
    db.add_projection(m_a, {"status": "COMMITTED", "n": 1})
    db.add_invoice_event(m_b)
    db.add_projection(m_b, {"status": "COMMITTED", "n": 2})

    store = _RecordingStore()
    published = []
    monkeypatch.setattr(invoice_worker, "PostgresInvoiceRepository", lambda _db: SimpleNamespace(
        get_committed_sale=lambda mid, tx: SimpleNamespace(model_dump=lambda: {"mid": mid, "tx": tx})
    ))
    monkeypatch.setattr(invoice_worker.CommittedSale, "model_validate", lambda data: data)
    monkeypatch.setattr(invoice_worker, "render_invoice", lambda sale: f"pdf-{sale['mid']}".encode())
    monkeypatch.setattr(firestore_projection, "publish", lambda client, row: published.append((str(row["merchant_id"]), row["sequence"])))

    result = drain_outboxes.drain_all(max_merchants=10, limit=10, db=db, client=object(), store=store)
    assert result == {
        "merchants_seen": 2,
        "merchants_processed": 2,
        "invoices_processed": 2,
        "projections_delivered": 2,
        "failed_merchants": 0,
        "pending": False,
    }
    assert set(db.transaction_log) == {m_a, m_b}
    assert sorted(published) == sorted([(m_a, 1), (m_b, 2)])
    assert len(store.objects) == 2


def test_one_merchant_failure_does_not_stop_another_merchant(monkeypatch):
    m_a, m_b = sorted([str(uuid4()), str(uuid4())])
    monkeypatch.setattr(drain_outboxes, "discover_pending_merchants", lambda max_m, db=None: [m_a, m_b])

    def fake_retry(mid, *, limit):
        if mid == m_a:
            raise ConnectionError("Firestore offline for tenant A")
        return {"delivered": 2, "pending": False}

    def fake_invoice(mid, *, limit):
        if mid == m_a:
            return {"processed": 1, "failed": 0, "pending": False}
        return {"processed": 3, "failed": 0, "pending": False}

    monkeypatch.setattr(drain_outboxes, "retry", fake_retry)
    monkeypatch.setattr(drain_outboxes, "claim_and_process_invoices", fake_invoice)

    result = drain_outboxes.drain_all(max_merchants=10, limit=10)
    assert result == {
        "merchants_seen": 2,
        "merchants_processed": 1,
        "invoices_processed": 4,
        "projections_delivered": 2,
        "failed_merchants": 1,
        "pending": True,
    }


def test_merchant_with_no_pending_work_is_skipped(monkeypatch):
    m_pending, m_done, m_unapproved = str(uuid4()), str(uuid4()), str(uuid4())
    db = _MultiTenantFakeDb()
    db.add_merchant(m_pending, approved=True)
    db.add_merchant(m_done, approved=True)
    db.add_merchant(m_unapproved, approved=False)
    db.add_invoice_event(m_pending, status="PENDING")
    db.add_invoice_event(m_done, status="DONE")
    db.add_projection(m_done, {"status": "COMMITTED"}, delivered=True)
    db.add_invoice_event(m_unapproved, status="PENDING")

    seen_calls = []
    monkeypatch.setattr(drain_outboxes, "retry", lambda mid, **kw: (seen_calls.append(("proj", mid)) or {"delivered": 0, "pending": False}))
    monkeypatch.setattr(drain_outboxes, "claim_and_process_invoices", lambda mid, **kw: (seen_calls.append(("inv", mid)) or {"processed": 1, "failed": 0, "pending": False}))

    result = drain_outboxes.drain_all(max_merchants=10, limit=10, db=db)
    assert result["merchants_seen"] == 1
    assert result["merchants_processed"] == 1
    assert seen_calls == [("proj", m_pending), ("inv", m_pending)]


def test_tenant_a_cannot_read_or_update_tenant_b_rows(monkeypatch):
    m_a, m_b = str(uuid4()), str(uuid4())
    db = _MultiTenantFakeDb()
    db.add_merchant(m_a)
    db.add_merchant(m_b)
    tx_b = db.add_invoice_event(m_b, status="PENDING")
    db.add_projection(m_b, {"status": "COMMITTED"})

    # Processing Tenant A must never claim or deliver Tenant B's pending rows.
    assert invoice_worker.claim_and_process_invoices(m_a, db=db, store=_RecordingStore()) == {
        "processed": 0,
        "failed": 0,
        "pending": False,
    }
    assert firestore_projection.retry(m_a, db=db, client=object()) == {
        "delivered": 0,
        "pending": False,
    }
    assert invoice_worker.get_invoice_artifact_status(m_a, tx_b, db=db) is None
    assert db.committed_events[0]["status"] == "PENDING"
    assert db.projection_outbox[0]["delivered_at"] is None


def test_projection_sequence_ordering_preserved(monkeypatch):
    m_a = str(uuid4())
    db = _MultiTenantFakeDb()
    db.add_merchant(m_a)
    db.add_projection(m_a, {"step": "first"})
    db.add_projection(m_a, {"step": "second"})
    # Insert out of sequence order in storage to confirm SQL ORDER BY sequence rules.
    db.projection_outbox.reverse()

    delivered = []
    with monkeypatch.context() as mp:
        mp.setattr(
            firestore_projection,
            "publish",
            lambda client, row: delivered.append((row["sequence"], row["payload"]["step"])),
        )
        assert firestore_projection.retry(m_a, db=db, client=object(), limit=1) == {"delivered": 1, "pending": True}
        assert firestore_projection.retry(m_a, db=db, client=object(), limit=5) == {"delivered": 1, "pending": False}
    assert delivered == [(1, "first"), (2, "second")]

    # Direct publish must skip stale sequences when Firestore already has a newer sequence.
    writes = []

    class FakeDoc:
        def __init__(self, seq):
            self.exists = seq is not None
            self._seq = seq

        def to_dict(self):
            return {"projection_sequence": self._seq} if self._seq is not None else {}

    class FakeTxn:
        def set(self, ref, data):
            writes.append((ref, data))

    class FakeRef:
        def __init__(self, seq):
            self._seq = seq

        def get(self, transaction=None, timeout=None):
            return FakeDoc(self._seq)

    class FakeClient:
        def __init__(self, existing_seq):
            self._ref = FakeRef(existing_seq)

        def document(self, path):
            return self._ref

        def transaction(self, max_attempts=2):
            return FakeTxn()

    import sys
    fake_firestore = SimpleNamespace(transactional=lambda fn: (lambda txn: fn(txn)))
    monkeypatch.setitem(sys.modules, "google.cloud", SimpleNamespace(firestore=fake_firestore))
    monkeypatch.setitem(sys.modules, "google.cloud.firestore", fake_firestore)

    firestore_projection.publish(
        FakeClient(existing_seq=5),
        {"document_path": "merchants/a/p/1", "sequence": 4, "payload": {"x": 1}, "merchant_id": m_a},
    )
    assert writes == []
    firestore_projection.publish(
        FakeClient(existing_seq=5),
        {"document_path": "merchants/a/p/1", "sequence": 6, "payload": {"x": 2}, "merchant_id": m_a},
    )
    assert len(writes) == 1 and writes[0][1]["projection_sequence"] == 6


def test_empty_queue_cli_exits_successfully(monkeypatch, capsys):
    monkeypatch.setattr(drain_outboxes, "discover_pending_merchants", lambda max_m, db=None: [])
    exit_code = drain_outboxes.main(["--all-merchants"])
    payload = json.loads(capsys.readouterr().out)
    assert exit_code == 0
    assert payload == {
        "merchants_seen": 0,
        "merchants_processed": 0,
        "invoices_processed": 0,
        "projections_delivered": 0,
        "failed_merchants": 0,
        "pending": False,
    }


def test_pending_queue_cli_returns_nonzero_signal(monkeypatch, capsys):
    m1, m2 = str(uuid4()), str(uuid4())
    monkeypatch.setattr(drain_outboxes, "discover_pending_merchants", lambda max_m, db=None: [m1, m2])
    monkeypatch.setattr(drain_outboxes, "retry", lambda mid, *, limit: {"delivered": 1, "pending": False})
    monkeypatch.setattr(drain_outboxes, "claim_and_process_invoices", lambda mid, *, limit: {"processed": 1, "failed": 0, "pending": False})

    # max_merchants=1 sees m1 and leaves m2 pending -> nonzero exit signal.
    exit_code = drain_outboxes.main(["--all-merchants", "--max-merchants", "1", "--limit", "5"])
    payload = json.loads(capsys.readouterr().out)
    assert exit_code == 1
    assert payload["merchants_seen"] == 1
    assert payload["merchants_processed"] == 1
    assert payload["pending"] is True


def test_cli_validation_and_single_merchant_recovery(monkeypatch, capsys):
    valid_mid = str(uuid4())
    for bad_args in (
        [],
        ["--all-merchants", "--merchant-id", valid_mid],
        ["--merchant-id", "not-a-uuid"],
        ["--merchant-id", valid_mid, "--max-merchants", "5"],
        ["--all-merchants", "--max-merchants", "0"],
        ["--all-merchants", "--limit", "1001"],
    ):
        with pytest.raises(SystemExit) as exc:
            drain_outboxes.main(bad_args)
        assert exc.value.code == 2

    monkeypatch.setattr(drain_outboxes, "retry", lambda mid, *, limit: {"delivered": 1, "pending": False})
    monkeypatch.setattr(drain_outboxes, "claim_and_process_invoices", lambda mid, *, limit: {"processed": 1, "failed": 0, "pending": False})
    exit_code = drain_outboxes.main(["--merchant-id", valid_mid, "--limit", "10"])
    payload = json.loads(capsys.readouterr().out)
    assert exit_code == 0
    assert payload["projections"]["delivered"] == 1
    assert payload["invoices"]["processed"] == 1
