# Durable outbox workers

Committed sales create an invoice PDF event in PostgreSQL. The API can process it while active; `scripts/drain_outboxes.py` also drains invoice events and Firestore projections after the API has scaled to zero. The invoice worker claims rows with `FOR UPDATE SKIP LOCKED`, leases them, and fences completion by claim attempt. PDF bytes are stored with create-only GCS writes; failures stay in PostgreSQL for retry. The API exposes paginated invoice status and PDF download under `/api/v1/workflow/invoices`.

The `speaksphere-outbox` Cloud Run Job uses the API image, existing `speaksphere-runtime` identity, Cloud SQL connection, database secret, and private invoice bucket. Cloud Scheduler runs it every five minutes with a dedicated `speaksphere-scheduler` identity that can invoke only that job. Cloud Build updates the job image after the API image deploys. The schedule is **paused until this source is pushed and the new job image is verified**.

To check a release after pushing, compare the job image tag with the deployed API commit, then run and inspect one execution:

```sh
gcloud run jobs describe speaksphere-outbox --project=speaksphere-dev --region=asia-south1 --format='value(spec.template.template.containers[0].image)'
gcloud run jobs execute speaksphere-outbox --project=speaksphere-dev --region=asia-south1 --wait
gcloud run jobs executions list --job=speaksphere-outbox --project=speaksphere-dev --region=asia-south1 --limit=3
gcloud scheduler jobs resume speaksphere-outbox --project=speaksphere-dev --location=asia-south1
```

The job currently targets the approved Siva Rama Industries merchant. Before adding another merchant who needs offline delivery, provision a tenant scoped job and schedule for that merchant. This single tenant schedule is the current product limit; an automatic tenant discovery or task queue is needed before open signup. The API still retries active tenants during requests.
