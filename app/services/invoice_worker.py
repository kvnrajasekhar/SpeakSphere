"""Durable PostgreSQL invoice outbox worker and artifact status queries."""
from __future__ import annotations

import logging
import math
from pathlib import Path
from hashlib import sha256
from typing import Any

from config import settings
from app.services import postgres_ledger as ledger
from pdf_service.generate_invoice import CommittedSale, LocalArtifactStore, render_invoice
from pdf_service.postgres_repository import PostgresInvoiceRepository

logger = logging.getLogger(__name__)
TEMPLATE_VERSION = "basic_v1"
LEASE_SECONDS = 60


def get_artifact_store():
    """Return the configured immutable artifact store (local volume or GCS)."""
    if settings.INVOICE_LOCAL_ROOT:
        return LocalArtifactStore(Path(settings.INVOICE_LOCAL_ROOT))
    if settings.GCS_BUCKET_NAME and settings.is_production:
        from pdf_service.gcs_store import GCSArtifactStore
        return GCSArtifactStore(settings.GCS_BUCKET_NAME)
    if settings.GCS_BUCKET_NAME and not settings.INVOICE_LOCAL_ROOT:
        try:
            from pdf_service.gcs_store import GCSArtifactStore
            return GCSArtifactStore(settings.GCS_BUCKET_NAME)
        except Exception:
            pass
    return LocalArtifactStore(Path("output") / "invoices")


def read_artifact_bytes(storage_key: str, store=None) -> bytes:
    """Read stored PDF bytes from local storage or GCS."""
    active_store = store or get_artifact_store()
    if isinstance(active_store, LocalArtifactStore):
        target = active_store.root / storage_key
        if not target.exists():
            raise FileNotFoundError("Invoice PDF file not found")
        return target.read_bytes()
    blob = active_store._blob(storage_key)
    return blob.download_as_bytes()


def claim_and_process_invoices(
    merchant_id: str,
    *,
    limit: int = 10,
    db=None,
    store=None,
) -> dict[str, Any]:
    """Claim due committed_events for a merchant, render PDFs, and update invoice_artifacts."""
    active_db = db or ledger.get_db()
    active_store = store or get_artifact_store()
    repo = PostgresInvoiceRepository(active_db)
    claimed: list[dict[str, Any]] = []

    with active_db.transaction(merchant_id) as conn:
        ledger._merchant(conn, merchant_id)
        rows = conn.execute(
            """
            SELECT e.id AS event_id, e.invoice_id, e.attempt_count, i.transaction_id
            FROM committed_events e
            JOIN invoices i ON i.merchant_id = e.merchant_id AND i.id = e.invoice_id
            WHERE e.merchant_id = %s
              AND e.event_type = 'INVOICE_PDF_REQUESTED'
              AND e.available_at <= now()
              AND (
                  e.status IN ('PENDING', 'FAILED')
                  OR (e.status = 'PROCESSING' AND (e.lease_until IS NULL OR e.lease_until < now()))
              )
            ORDER BY e.available_at, e.id
            LIMIT %s
            FOR UPDATE OF e SKIP LOCKED
            """,
            (merchant_id, limit),
        ).fetchall()

        for row in rows:
            next_attempt = int(row["attempt_count"]) + 1
            conn.execute(
                """
                UPDATE committed_events
                SET status = 'PROCESSING',
                    attempt_count = %s,
                    lease_until = now() + make_interval(secs => %s)
                WHERE merchant_id = %s AND id = %s
                """,
                (next_attempt, LEASE_SECONDS, merchant_id, row["event_id"]),
            )
            conn.execute(
                """
                UPDATE invoice_artifacts
                SET generation_status = 'GENERATING',
                    attempt_count = attempt_count + 1,
                    lease_until = now() + make_interval(secs => %s)
                WHERE merchant_id = %s AND invoice_id = %s AND template_version = %s
                """,
                (LEASE_SECONDS, merchant_id, row["invoice_id"], TEMPLATE_VERSION),
            )
            claimed.append(
                {
                    "event_id": str(row["event_id"]),
                    "invoice_id": str(row["invoice_id"]),
                    "transaction_id": str(row["transaction_id"]),
                    "attempt_count": next_attempt,
                }
            )

    processed = 0
    failed = 0
    for item in claimed:
        tx_id = item["transaction_id"]
        try:
            sale = repo.get_committed_sale(merchant_id, tx_id)
            sale = CommittedSale.model_validate(sale.model_dump())
            content = render_invoice(sale)
            digest = sha256(content).hexdigest()
            association = sha256(f"{merchant_id}\0{tx_id}".encode()).hexdigest()
            key = f"{association}/{digest}.pdf"
            active_store.put_if_absent(key, content)

            with active_db.transaction(merchant_id) as conn:
                owned = conn.execute(
                    """
                    UPDATE committed_events
                    SET status = 'DONE', lease_until = NULL, last_error_code = NULL
                    WHERE merchant_id = %s AND id = %s
                      AND status = 'PROCESSING' AND attempt_count = %s
                    RETURNING id
                    """,
                    (merchant_id, item["event_id"], item["attempt_count"]),
                ).fetchone()
                if not owned:
                    continue
                conn.execute(
                    """
                    INSERT INTO invoice_artifacts(
                        merchant_id, invoice_id, template_version, generation_status,
                        storage_key, sha256_hash, generated_at, safe_error_code, lease_until
                    )
                    VALUES (%s, %s, %s, 'GENERATED', %s, %s, now(), NULL, NULL)
                    ON CONFLICT (merchant_id, invoice_id, template_version)
                    DO UPDATE SET
                        generation_status = 'GENERATED',
                        storage_key = EXCLUDED.storage_key,
                        sha256_hash = EXCLUDED.sha256_hash,
                        generated_at = COALESCE(invoice_artifacts.generated_at, now()),
                        safe_error_code = NULL,
                        lease_until = NULL
                    """,
                    (merchant_id, item["invoice_id"], TEMPLATE_VERSION, key, digest),
                )
            processed += 1
        except Exception as exc:
            error_code = type(exc).__name__[:64]
            backoff_seconds = min(300, 5 * (2 ** min(item["attempt_count"], 6)))
            logger.warning("Invoice worker failed for %s (%s)", tx_id, error_code)
            with active_db.transaction(merchant_id) as conn:
                owned = conn.execute(
                    """
                    UPDATE committed_events
                    SET status = 'FAILED',
                        available_at = now() + make_interval(secs => %s),
                        lease_until = NULL,
                        last_error_code = %s
                    WHERE merchant_id = %s AND id = %s
                      AND status = 'PROCESSING' AND attempt_count = %s
                    RETURNING id
                    """,
                    (backoff_seconds, error_code, merchant_id, item["event_id"], item["attempt_count"]),
                ).fetchone()
                if not owned:
                    continue
                conn.execute(
                    """
                    UPDATE invoice_artifacts
                    SET generation_status = 'FAILED',
                        lease_until = NULL,
                        safe_error_code = %s
                    WHERE merchant_id = %s AND invoice_id = %s AND template_version = %s
                    """,
                    (error_code, merchant_id, item["invoice_id"], TEMPLATE_VERSION),
                )
            failed += 1

    with active_db.transaction(merchant_id) as conn:
        pending_row = conn.execute(
            """
            SELECT EXISTS(
                SELECT 1 FROM committed_events
                WHERE merchant_id = %s
                  AND event_type = 'INVOICE_PDF_REQUESTED'
                  AND status IN ('PENDING', 'FAILED', 'PROCESSING')
            ) AS has_pending
            """,
            (merchant_id,),
        ).fetchone()
    return {
        "processed": processed,
        "failed": failed,
        "pending": bool(pending_row["has_pending"]) if pending_row else False,
    }


def list_invoice_artifacts(
    merchant_id: str,
    *,
    page: int = 1,
    page_size: int = 20,
    db=None,
) -> dict[str, Any]:
    """List paginated invoice artifact statuses for a merchant."""
    active_db = db or ledger.get_db()
    offset = (page - 1) * page_size
    with active_db.transaction(merchant_id) as conn:
        ledger._merchant(conn, merchant_id)
        count_row = conn.execute(
            "SELECT count(*) AS total FROM invoices WHERE merchant_id = %s",
            (merchant_id,),
        ).fetchone()
        total_items = int(count_row["total"]) if count_row else 0
        rows = conn.execute(
            """
            SELECT i.id AS invoice_id,
                   i.transaction_id,
                   i.invoice_number,
                   i.invoice_date,
                   i.currency,
                   i.total_amount,
                   COALESCE(a.generation_status, 'PENDING') AS generation_status,
                   a.storage_key,
                   a.sha256_hash,
                   a.generated_at,
                   a.safe_error_code
            FROM invoices i
            LEFT JOIN invoice_artifacts a
              ON a.merchant_id = i.merchant_id
             AND a.invoice_id = i.id
             AND a.template_version = %s
            WHERE i.merchant_id = %s
            ORDER BY i.invoice_date DESC, i.invoice_number DESC
            LIMIT %s OFFSET %s
            """,
            (TEMPLATE_VERSION, merchant_id, page_size, offset),
        ).fetchall()

    items = []
    for row in rows:
        tx_id = str(row["transaction_id"])
        status = row["generation_status"]
        items.append(
            {
                "invoice_id": str(row["invoice_id"]),
                "transaction_id": tx_id,
                "invoice_number": row["invoice_number"],
                "invoice_date": row["invoice_date"].isoformat() if row["invoice_date"] else None,
                "currency": row["currency"],
                "total_amount": float(row["total_amount"]),
                "status": status,
                "sha256": row["sha256_hash"],
                "generated_at": row["generated_at"].isoformat() if row["generated_at"] else None,
                "error_code": row["safe_error_code"],
                "download_path": f"/api/v1/workflow/invoices/{tx_id}/pdf" if status == "GENERATED" else None,
            }
        )
    total_pages = max(1, math.ceil(total_items / page_size)) if total_items else 1
    return {
        "data": items,
        "pagination": {
            "page": page,
            "page_size": page_size,
            "total_items": total_items,
            "total_pages": total_pages,
        },
    }


def get_invoice_artifact_status(
    merchant_id: str,
    transaction_id: str,
    *,
    db=None,
) -> dict[str, Any] | None:
    """Fetch a single invoice artifact status by transaction_id."""
    active_db = db or ledger.get_db()
    with active_db.transaction(merchant_id) as conn:
        ledger._merchant(conn, merchant_id)
        row = conn.execute(
            """
            SELECT i.id AS invoice_id,
                   i.transaction_id,
                   i.invoice_number,
                   i.invoice_date,
                   i.currency,
                   i.total_amount,
                   COALESCE(a.generation_status, 'PENDING') AS generation_status,
                   a.storage_key,
                   a.sha256_hash,
                   a.generated_at,
                   a.safe_error_code
            FROM invoices i
            LEFT JOIN invoice_artifacts a
              ON a.merchant_id = i.merchant_id
             AND a.invoice_id = i.id
             AND a.template_version = %s
            WHERE i.merchant_id = %s AND i.transaction_id = %s
            """,
            (TEMPLATE_VERSION, merchant_id, transaction_id),
        ).fetchone()
    if not row:
        return None
    tx_id = str(row["transaction_id"])
    status = row["generation_status"]
    return {
        "invoice_id": str(row["invoice_id"]),
        "transaction_id": tx_id,
        "invoice_number": row["invoice_number"],
        "invoice_date": row["invoice_date"].isoformat() if row["invoice_date"] else None,
        "currency": row["currency"],
        "total_amount": float(row["total_amount"]),
        "status": status,
        "storage_key": row["storage_key"],
        "sha256": row["sha256_hash"],
        "generated_at": row["generated_at"].isoformat() if row["generated_at"] else None,
        "error_code": row["safe_error_code"],
        "download_path": f"/api/v1/workflow/invoices/{tx_id}/pdf" if status == "GENERATED" else None,
    }
