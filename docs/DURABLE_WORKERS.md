# Durable outbox workers

Committed sales create an invoice PDF event in PostgreSQL. The API can process it while active; `scripts/drain_outboxes.py` also drains invoice events and Firestore projections after the API has scaled to zero. The invoice worker claims rows with `FOR UPDATE SKIP LOCKED`, leases them, and fences completion by claim attempt. PDF bytes are stored with create-only GCS writes; failures stay in PostgreSQL for retry. The API exposes paginated invoice status and PDF download under `/api/v1/workflow/invoices`.

The `speaksphere-outbox` Cloud Run Job uses the API image, existing `speaksphere-runtime` identity, Cloud SQL connection, database and session signing secrets, and private invoice bucket. The session secret is required because importing `app.services` initializes the FastAPI app. Cloud Scheduler runs the shared job every five minutes (`python -m scripts.drain_outboxes --all-merchants`) with a dedicated `speaksphere-scheduler` identity that can invoke only that job. Cloud Build updates the job image after the API image deploys. Keep the scheduler paused until the migration (`models/migrations/20261205_outbox_merchant_discovery.sql`) is applied, the new image is deployed, and a manual execution succeeds.

To check a release after pushing, compare the job image tag with the deployed API commit, then run and inspect one execution:

```sh
gcloud run jobs describe speaksphere-outbox --project=speaksphere-dev --region=asia-south1 --format=json | python3 -c 'import json,sys; j=json.load(sys.stdin); print(j["spec"]["template"]["spec"]["template"]["spec"]["containers"][0]["image"])'
gcloud run jobs execute speaksphere-outbox --project=speaksphere-dev --region=asia-south1 --wait
gcloud run jobs executions list --job=speaksphere-outbox --project=speaksphere-dev --region=asia-south1 --limit=3
gcloud scheduler jobs describe speaksphere-outbox --project=speaksphere-dev --location=asia-south1 --format='value(state,schedule)'
```

The shared job discovers approved merchants with due rows in `committed_events` or undelivered rows in `projection_outbox` via the RLS-safe `discover_pending_outbox_merchants` function, drains each merchant in isolated tenant transactions within bounded `--max-merchants` and `--limit` batches, and continues past individual merchant failures. Single-merchant recovery remains available via `python -m scripts.drain_outboxes --merchant-id <UUID>`. The API still retries active tenants during requests.
