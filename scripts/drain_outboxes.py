"""Drain pending Firestore projections and invoice PDF outboxes across tenants."""
import argparse
import json
from uuid import UUID

from app.services.firestore_projection import retry
from app.services.invoice_worker import claim_and_process_invoices
from app.services.postgres_db import PostgresDatabase


def _call_worker(work, merchant_id: str, limit: int, **optional):
    kwargs = {"limit": limit}
    for key, value in optional.items():
        if value is not None:
            kwargs[key] = value
    return work(merchant_id, **kwargs)


def discover_pending_merchants(max_merchants: int = 100, *, db=None) -> list[str]:
    """Return approved merchant UUIDs with due invoice or projection outbox work."""
    active_db = db or PostgresDatabase()
    with active_db.read_only() as conn:
        rows = conn.execute(
            "SELECT merchant_id FROM discover_pending_outbox_merchants(%s)",
            (max_merchants,),
        ).fetchall()
    return [str(row["merchant_id"]) for row in rows]


def drain(merchant_id: str, limit: int = 100, *, db=None, client=None, store=None) -> dict:
    """Drain projections and invoice events for one merchant without sharing transactions."""
    result = {}
    workers = (
        ("projections", retry, {"db": db, "client": client}),
        ("invoices", claim_and_process_invoices, {"db": db, "store": store}),
    )
    for name, work, optional in workers:
        try:
            result[name] = _call_worker(work, merchant_id, limit, **optional)
        except Exception as exc:
            result[name] = {"error": type(exc).__name__}
    return result


def drain_all(
    max_merchants: int = 100,
    limit: int = 100,
    *,
    db=None,
    client=None,
    store=None,
) -> dict:
    """Discover approved merchants with pending outbox work and drain in bounded batches."""
    if not 1 <= max_merchants <= 1000:
        raise ValueError("max_merchants must be between 1 and 1000")
    if not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")

    discovered = discover_pending_merchants(max_merchants + 1, db=db)
    has_more_merchants = len(discovered) > max_merchants
    merchants = discovered[:max_merchants]

    merchants_processed = 0
    invoices_processed = 0
    projections_delivered = 0
    failed_merchants = 0
    pending = has_more_merchants

    for merchant_id in merchants:
        try:
            outcome = drain(merchant_id, limit, db=db, client=client, store=store)
        except Exception:
            failed_merchants += 1
            pending = True
            continue

        proj = outcome.get("projections") or {}
        inv = outcome.get("invoices") or {}
        proj_failed = "error" in proj
        inv_failed = "error" in inv

        if not proj_failed:
            projections_delivered += int(proj.get("delivered", 0))
        if not inv_failed:
            invoices_processed += int(inv.get("processed", 0))

        if proj_failed or inv_failed:
            failed_merchants += 1
            pending = True
        else:
            merchants_processed += 1

        if proj.get("pending") or inv.get("pending"):
            pending = True

    return {
        "merchants_seen": len(merchants),
        "merchants_processed": merchants_processed,
        "invoices_processed": invoices_processed,
        "projections_delivered": projections_delivered,
        "failed_merchants": failed_merchants,
        "pending": pending,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--merchant-id", type=UUID)
    mode.add_argument("--all-merchants", action="store_true")
    parser.add_argument("--max-merchants", type=int, default=None)
    parser.add_argument("--limit", type=int, default=100)
    args = parser.parse_args(argv)

    if not 1 <= args.limit <= 1000:
        parser.error("--limit must be between 1 and 1000")

    if args.all_merchants:
        max_merchants = 100 if args.max_merchants is None else args.max_merchants
        if not 1 <= max_merchants <= 1000:
            parser.error("--max-merchants must be between 1 and 1000")
        outcome = drain_all(max_merchants=max_merchants, limit=args.limit)
        print(json.dumps(outcome))
        return 1 if outcome["failed_merchants"] > 0 or outcome["pending"] else 0

    if args.max_merchants is not None:
        parser.error("--max-merchants is only valid with --all-merchants")

    outcome = drain(str(args.merchant_id), args.limit)
    print(json.dumps(outcome))
    has_error = any("error" in value for value in outcome.values() if isinstance(value, dict))
    has_pending = any(value.get("pending") for value in outcome.values() if isinstance(value, dict))
    return 1 if (has_error or has_pending) else 0


if __name__ == "__main__":
    raise SystemExit(main())
