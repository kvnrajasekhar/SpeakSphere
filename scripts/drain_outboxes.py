"""Drain both tenant outboxes in one scheduled Cloud Run Job execution.

shortcut: one job covers one merchant; provision a job for each new merchant until
a tenant discovery queue exists.
"""
import argparse
import json
from uuid import UUID

from app.services.firestore_projection import retry
from app.services.invoice_worker import claim_and_process_invoices


def drain(merchant_id: str, limit: int = 100) -> dict:
    result = {}
    for name, work in (("projections", retry), ("invoices", claim_and_process_invoices)):
        try:
            result[name] = work(merchant_id, limit=limit)
        except Exception as exc:
            result[name] = {"error": type(exc).__name__}
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--merchant-id", required=True, type=UUID)
    parser.add_argument("--limit", type=int, default=100)
    args = parser.parse_args()
    if not 1 <= args.limit <= 1000:
        parser.error("--limit must be between 1 and 1000")
    outcome = drain(str(args.merchant_id), args.limit)
    print(json.dumps(outcome))
    raise SystemExit(1 if any("error" in value for value in outcome.values()) else 0)
