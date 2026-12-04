"""Tenant-scoped invoice PDF outbox recovery for Cloud Run Jobs or operators."""
import argparse
import json
from uuid import UUID

from app.services.invoice_worker import claim_and_process_invoices

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--merchant-id", required=True, type=UUID)
    parser.add_argument("--limit", type=int, default=100)
    args = parser.parse_args()
    if not 1 <= args.limit <= 1000:
        parser.error("--limit must be between 1 and 1000")
    result = claim_and_process_invoices(str(args.merchant_id), limit=args.limit)
    print(json.dumps(result))
    raise SystemExit(1 if result["pending"] else 0)
