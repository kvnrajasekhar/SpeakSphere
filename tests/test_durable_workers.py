from contextlib import contextmanager
from types import SimpleNamespace

from app.services import invoice_worker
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
