# GCP demo deployment proposal — 4 December 2026

Status: local backend acceptance is passing; no GCP resources have been created by this work.

## Verified project state

- Project: `speaksphere-dev`.
- Cloud Run: no services (console).
- Cloud SQL: `gcloud sql instances list` returned zero instances.
- Firestore: existing `(default)` native database in `asia-south2`; reuse it.
- Intended backend/Vertex region: `asia-south1` (Mumbai), not AWS `ap-south-1`.
- Model selected for the bounded probe: `gemini-3.8-live`, documented for this region.
- Local Vertex probe: blocked by missing Application Default Credentials.
- Cloud Shell authorization was completed, but browser transport disconnected before a real model check.
- Existing secrets, buckets, Artifact Registry repositories and service accounts still need read-only inspection.

## Proposed resources — tell the owner before creation

| Resource | Proposed name/configuration | Purpose and cost behavior |
| --- | --- | --- |
| PostgreSQL 17 | `speaksphere-staging-db`, `asia-south1`, Enterprise/shared-core `db-f1-micro`, single zone, 10 GiB storage; confirm availability/estimate in console | Authoritative ledger; compute and storage incur ongoing charges. Smallest demo option, without a production SLA. |
| SQL database and restricted role | `speaksphere_staging`, non-owner/non-superuser/non-BYPASSRLS application login | Fresh schema and tenant isolation. Never test against a production ledger. |
| Cloud Run | `speaksphere-staging`, 1 CPU/1 GiB, min 0/max 2 instances, concurrency 8 | Backend HTTP and WebSocket demo. Usage-based charges; no production traffic cutover. |
| Artifact Registry | reuse existing Docker repository, otherwise propose `speaksphere` in `asia-south1` | Store the backend-only image; storage/build usage may be billed. |
| Service account | reuse suitable account, otherwise `speaksphere-staging` | Runtime identity scoped to Vertex invocation, Cloud SQL connection, Firestore projections, selected secrets and selected PDF bucket. Show exact IAM bindings first. |
| Secret Manager | reuse suitable secrets, otherwise staging DB URL and a generated session-signing secret | Credentials stay out of Git and logs. Secret versions/access may be billed. No Gemini API-key secret is needed for Vertex. |
| PDF bucket | reuse suitable bucket; otherwise propose a staging artifact bucket after checking name/location | Invoice artifacts; storage/operations may be billed. No public bucket. |

The console estimate must be checked before choosing the SQL tier. No cost total or free deployment is promised. The owner can instead provide an approved hosted PostgreSQL database, which avoids provisioning Cloud SQL.

References: [Cloud SQL pricing](https://cloud.google.com/sql/pricing), [Cloud Run pricing](https://cloud.google.com/run/pricing), [Live model/regions](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-live).

## Release and verification gate

1. Reconnect browser/Cloud Shell or configure ADC in an approved command environment; never paste credentials into chat.
2. Inspect remaining resource metadata. Run `python scripts/check_gcp_readiness.py --project speaksphere-dev --region asia-south1` in a gcloud environment.
3. Run the bounded Live probe under an authorized identity; require `LIVE_AUDIO_RECEIVED: PCM 24000 Hz`.
4. Review the resource estimate and exact IAM plan with the owner before provisioning.
5. Install `models/postgres_schema.sql` only into a new empty staging DB. Existing installs instead apply the two dated migrations after backup/review. Grant the restricted app role table and identity-sequence access; exercise RLS.
6. The owner commits the reviewed changes. This agent does not commit or push. `deploy.sh` requires a clean exact `RELEASE_SHA`, pre-existing resources, configured secret names, image location and OAuth origin/client.
7. The first staging service needs an explicitly reviewed initial deployment; subsequent releases use `deploy.sh` with a no-traffic tagged revision. Build configuration is `cloudbuild.backend.yaml`, using `Dockerfile.backend`; frontend code is not built or changed.
8. Verify real OAuth, origin/CSRF enforcement, microphone PCM -> Gemini -> 24 kHz audio, proposals -> policy approval -> exact-revision commit, Firestore delivery, confirmed undo, reconnect recovery, invoice recovery, and idle/disconnect behavior.
9. Do not announce GCP demo readiness until those hosted checks pass. Keep production traffic unchanged.

## Outbox runtime behavior

The in-process dispatcher retries jobs for authenticated active tenants. Durable SQL rows survive restarts; a later authenticated request or socket reconnect registers that tenant again. While a Live socket holds a Cloud Run request open, retry processing has request CPU. A tenant-specific `scripts/drain_projections.py --merchant-id UUID` command supports recovery when no client is active. Guaranteed offline delivery with all instances scaled to zero requires a separately reviewed scheduled job/queue; no such GCP resource has been created.

## Commercial-product data continuity decision

The owner clarified this is intended to become a commercial product, not only a hackathon demo. Keep staging configuration separate, retain PostgreSQL data and audit history, and apply versioned migrations rather than rebuilding an existing database.

The console offers a 30-day PostgreSQL 18 trial in asia-south1 with 8 vCPUs/64 GB/100 GB. Local PostgreSQL 18 acceptance passed: 79 selected tests and the full fresh-schema SQL checks. The trial is a viable development option, pending explicit creation approval. Instance resources cost zero during the trial unless upgraded; network/final-backup and other GCP service charges can still apply. It is not a permanent production tier and has no normal backup/restore support.

For production, either upgrade the same instance in place (data remains; no database-copy network transfer), or migrate to a separately priced instance using PostgreSQL export/restore plus schema, row-count and ledger-balance verification before switching application configuration. Compare the paid target configuration before upgrading the trial's large preset machine. Keep the target, migration worker and any temporary storage in the same region where possible. Do not route the database copy through a developer laptop unnecessarily.

Current listed network rates: eligible same-region GCP transfers can be free; listed Cloud SQL cross-region transfer is USD 0.12/GiB; ordinary internet egress is USD 0.19/GiB. Destination ingress to Cloud SQL is free, but source, storage, temporary compute and production-instance costs may still apply. Exact cost depends on the selected route and retained data; these are network rates, not a complete migration quote.

Sources: [trial, upgrade and limitations](https://docs.cloud.google.com/sql/docs/postgres/free-trial-instance), [network and instance pricing](https://cloud.google.com/sql/pricing). No free-trial or paid instance has been created by this agent.
