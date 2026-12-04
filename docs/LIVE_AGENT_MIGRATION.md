# Live agent backend migration — 4 December 2026

## Four-phase status

| Phase | Implemented | Acceptance remaining |
| --- | --- | --- |
| 1. Catalog and stock | Tenant product/variant resolution, blank-start sales, deterministic ambiguity holds, inferred discounts within the 25% band, variant stock posting and negative-stock policy. New Google merchants use WARN_ALLOW; existing policies are preserved. Catalog creation occurs only inside confirmed posting. | Local PostgreSQL acceptance passed. |
| 2. Payments and commit | ADK tools, split validation, credit/below-cost exception reasons, explicit same-owner approval bound to candidate revision + policy digest + expiry, guarded atomic SQL posting, durable tenant outbox, ordered/idempotent Firestore publisher, automatic active-tenant retries and a recovery CLI. | Real Firestore delivery under the staging identity. SQL/outage/retry acceptance passed locally. |
| 3. Undo and live bridge | Explicitly confirmed compensating undo, exact compensation enforced by SQL, one reversal per original, concurrent retry safety, cancellation, net daily summaries, detailed undo read-back; full-duplex ADK bridge, serialized audio output, interruption flushing, bounded queues/timeouts, telemetry and business-state recovery. | Real provider audio/offsets, device playback and hosted reconnect checks. Local transport/SQL tests passed. |
| 4. Vertex and GCP demo | Vertex ADC path, bounded Live probe, metadata-only preflight, backend-only image and Cloud Build configuration, guarded staging release script. Local image build/start/health passed. | Real Vertex audio, staging infrastructure, real OAuth, hosted WebSocket/Firestore/PDF verification and deployment. No GCP resource created in this work. |

The owner explicitly requested notification before creating any GCP resource.
See [the concrete GCP proposal](GCP_DEMO_READINESS.md). No commit or push was made.
No frontend files were edited. Google A2A is not required or added.

## Evidence and limits

The final selected backend acceptance suite passed: **79 tests on PostgreSQL 18**,
with earlier PostgreSQL 17 acceptance also passing. Tests used
a restricted non-owner/non-superuser/non-BYPASSRLS application role. The
complete fresh schema and repository SQL integrity assertions also passed.
Backend-only Docker packaging built, started against PostgreSQL, and returned
HTTP 200 from `/health`. Later final verification results are recorded in the task log.

The real Vertex probe in `speaksphere-dev`, `asia-south1`, with
`gemini-3.8-live` failed at missing ADC, before a provider session was established.
Cloud Shell metadata checks confirmed no Cloud SQL instances and no Cloud Run
services, and an existing Firestore `(default)` database in `asia-south2`.
Cloud Shell was authorized, but browser connectivity has been intermittent.
These observations do not establish hosted demo readiness.

## Deterministic tool and confirmation boundary

ADK exposes `resolve_or_stage_item`, `validate_split_payment_and_credit`,
`commit_transaction`, `revert_transaction`, and the read-only `inventory` tool.
The old Python `propose_transaction` method remains a compatibility alias.
Merchant identity is captured by the server; no model argument supplies it.

Resolution stages facts without catalog writes. The agent reads back the exact
persisted candidate and calls validation. Exceptions return
`REQUIRES_OWNER_APPROVAL`. The owner approval endpoint requires the current
revision, displayed policy digest and an explicit acknowledgement. The same
signed-in business owner approves; no separate account or RBAC is introduced.
The approval is distinct from ordinary commit and expires with the candidate.
Every commit rechecks the current costs, credit balance and approved policy.

The model's `commit_transaction` returns `CONFIRMATION_REQUIRED`; it cannot
mint user authorization. A signed client confirmation reaches the existing
confirmation/SQL boundary. Do not expose a model-supplied `confirmed=true` flag
as authority. PostgreSQL is authoritative for financial facts and approvals;
Firestore is a transient projection.

Undo stages a server-built snapshot of the latest unreversed sale, collection
or stock addition. It includes the original transaction, items, payment split,
party and amounts for read-back. Explicit confirmation posts inverted payment,
khata, stock and journal facts atomically. Original facts and invoices remain
immutable. The DB verifies exact compensation and prevents a second reversal.
Older transactions require undoing later unreversed business transactions first.
Daily financial summaries include the compensating effects on the reversal date.

## HTTP workflow contract

All routes below are under `/api/v1/workflow`, require completed authenticated
identity, and enforce the existing Origin/CSRF rules on mutations. IDs never
authorize a tenant. Input/output schemas are exposed in OpenAPI.

| Method/path | Input and behavior |
| --- | --- |
| POST `/validation` | `candidate_id`, `revision`; returns status, reasons, policy_digest and expires_at. |
| POST `/owner-approvals` | Same IDs plus `policy_digest` and `acknowledge_exception: true`; stale policy fails. |
| POST `/commits` | Same candidate/revision, stable `request_id`, `confirm_read_back: true`; atomic confirmation. |
| POST `/reversals` | `transaction_id`, stable `request_id`; returns a staged undo candidate and revision. |
| POST `/reversals/confirmations` | Undo candidate/revision, stable request ID, `confirm_read_back: true`. |
| POST `/reversals/cancellations` | Undo candidate/revision and stable request ID; posts nothing. |
| GET `/recovery` | Current merchant's recent pending candidates and committed transaction outcomes; audio starts a new session. |
| POST `/projections/retry` | Scoped retry of durable pending projection jobs. |

Invalid input is 422, unauthenticated access is 401/403, stale/conflicting
workflow decisions are 409, and unavailable storage is 503. Following an
ambiguous outcome, recover SQL state before reusing the same intent/request ID.
Never generate a different key merely because a socket acknowledgement was lost.

## WebSocket contract v1

Open `/api/v1/voice/live` or `/ws/live` using the existing signed cookie and an
exact allowlisted Origin. Receive `session.ready` with formats, conversation ID,
limits and reconnect behavior. An unset model yields `LIVE_NOT_CONFIGURED`.

Input: binary signed 16-bit little-endian mono PCM at 16 kHz, at most 32,000
bytes/frame and an even byte count. JSON commands:

```json
{"type":"text","text":"Sold two shirts"}
{"type":"speech.end"}
{"type":"audio.end"}
{"type":"candidate.confirm","candidate_id":"ID","revision":"REVIEWED_HASH","request_id":"STABLE_INTENT_ID"}
{"type":"candidate.cancel","candidate_id":"ID","revision":"REVIEWED_HASH","request_id":"STABLE_INTENT_ID"}
{"type":"reversal.confirm","candidate_id":"UNDO_ID","revision":"REVIEWED_HASH","request_id":"STABLE_INTENT_ID"}
{"type":"reversal.cancel","candidate_id":"UNDO_ID","revision":"REVIEWED_HASH","request_id":"STABLE_INTENT_ID"}
{"type":"session.recover"}
{"type":"session.end"}
```

Native provider VAD handles normal speech boundaries. `audio.end` flushes a
stopped/muted stream; `speech.end` optionally marks client VAD end receipt.
Provider ACTIVITY_END signals also start timing. When the provider supplies a
valid audio offset still covered by the bounded input-frame history, timing uses
the server-ingress estimate for that sample boundary, including subsequent VAD
processing delay. Otherwise it uses provider signal receipt. `latency_basis`
and `measurement` identify the estimate; neither claims browser playback timing.

Output includes `transcript`, `audio`, `audio.interrupted`, `turn.complete`,
`candidate.updated`, `candidate.validation`, `reversal.updated`, `candidate.result`,
`session.recovered`, `session.expired`, `tool_trace`, `telemetry`, and `error`.
An `audio` metadata frame immediately precedes its raw PCM frame (provider
output expected at 24 kHz). The writer serializes every frame; queued audio from
an interrupted generation is dropped. The client must also clear local playback.

Telemetry emits `latency_ms`, `tool_trace`, `interrupted`, turn ID and timing basis.
An interruption before first audio emits null latency rather than a fabricated
sample. Tool traces omit raw arguments and secrets. No marker/provider end event
means there is no reliable speech-end latency sample; text-only turns are not
mislabelled as speech latency.

Limits: 64 input queue entries, 32 output entries, 60 seconds without client input,
300 seconds per socket, 9.6 MB total input PCM, 10-second output send deadline and
5-second cleanup deadline. The pinned/tested ADK 2.16 queue uses its internal
buffer field to enforce capacity; review this on SDK upgrades.

`RunConfig` enables BIDI, transcription, automatic VAD, interruptions and SDK
session resumption for recoverable provider reconnects within the active runner.
A disconnected browser opens a new authenticated socket, restores durable state
with `session.recover` or GET `/workflow/recovery`, and retries the same business
intent only after inspecting its outcome. This does not promise cross-instance
continuity of an in-memory transcript, raw audio or provider handles. A lost
socket does not imply that an already running SQL posting thread was canceled.

## Firestore projection and recovery

Approval documents use `sessions/{conversation_id}/approvals/{candidate_id}` for
server-generated Live conversation IDs. HTTP-only candidates use the merchant
ID as a stable approval namespace. Preview documents use the valid document path
`merchants/{merchant_id}/live_previews/{candidate_id}`.

A SQL outbox row is committed atomically with the authoritative operation.
Publication is ordered per tenant, uses a Firestore transaction and monotonic
projection sequence, and tolerates retries or an acknowledged-write failure.
The active-instance dispatcher retries registered tenants every five seconds;
authenticated HTTP access and Live activity register tenants, including after a
restart. An inactive/scaled-to-zero service cannot run an in-memory worker.
`scripts/drain_projections.py --merchant-id UUID` supports offline recovery; a
scheduled Cloud Run Job/queue requires a separately reviewed GCP resource.

## Packaging, deployment and remaining gate

`Dockerfile.backend` and `cloudbuild.backend.yaml` build only the backend.
`deploy.sh` requires a clean exact commit and existing reviewed resources, uses
Vertex ADC without a Gemini API-key secret, and deploys a tagged no-traffic
revision with min 0/max 2 instances, 1 CPU/1 GiB and concurrency 8. A new staging
service needs a separately reviewed initial deployment; this script refuses to
silently provision it. `.gcloudignore` excludes credentials, local output and the
frontend. Existing `Dockerfile` remains for the earlier combined application.

A fresh database uses `models/postgres_schema.sql`. Existing compatible installs
apply `20261204_owner_approval_projection.sql` and `20261204_confirmed_reversal.sql`
after review/backup. New tables and identity sequences need restricted-role grants.
Never run the full fresh-install schema over an existing financial database.

The active application has no WhatsApp webhook/send route or Meta initialization.
Legacy source/schema compatibility still exists; financial history was not erased.
Frontend capture/playback, local barge-in and review controls remain a later user
request. Device audio cannot be accepted merely by passing mocked transport tests.

References: the six handwritten pages and four-page drafted architecture PDF in
the parent workspace; [ADK streaming example](https://github.com/google/adk-docs/blob/main/examples/python/snippets/streaming/adk-streaming-ws/app/main.py),
[ADK Live configuration](https://github.com/google/adk-docs/blob/main/docs/live/configuration.md),
[Gemini Live model](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-live).
