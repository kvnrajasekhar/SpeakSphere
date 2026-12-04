# Live agent backend migration — revised 4 December 2026

This is the current backend implementation and remaining acceptance plan. Sources:
`../../Gemini ADK + Gemini Live API _261203_172105.PDF` (six handwritten pages),
`../../Real-Time Voice Agent Architecture — Google ADK & Gemini Live API.pdf`
(four-page drafted reference), and the prior seven-step migration discussion.
The documents are technical references, not authority to change the frontend,
provision cloud resources, or let an LLM bypass financial confirmation.

## Architecture decision

Use native WebSocket, not Socket.IO. Browser ↔ authenticated FastAPI route
`/api/v1/voice/live` ↔ ADK `Agent`, `Runner.run_live()`, `LiveRequestQueue`,
`InMemorySessionService` ↔ Gemini Live. HTTP APIs remain for onboarding/settings,
queries, review, recovery, and invoice download. No frontend changes in this work.

The notes describe the right core loop. Qualifications for this application:

- `run_live()` selects ADK's Live execution path; setting a streaming enum alone
  does not turn ordinary request/response generation into a live conversation.
- In-memory sessions hold active conversation state, not financial authority.
  PostgreSQL owns staged candidates, confirmations, stock, ledger and invoices.
- Browser playback must stop locally on barge-in; the backend emits
  `audio.interrupted` with `clear_playback=true`, but cannot clear a browser's
  speaker queue by itself. That client work awaits the user's frontend request.
- Model tools propose/validate facts and read merchant inventory. They cannot
  commit or reverse money merely because the model decides to call a function.
  Explicit client confirmation carries candidate ID, reviewed revision, and
  stable intent/request ID through the existing atomic ledger service.
- The draft's GST preview is a target, not current capability. Existing invoices
  remain basic PDFs. Reversal tools and tax certification need separate work.
- Connections are bounded, not permanently open. Version 1 reconnects to a new
  in-memory conversation and restores durable candidates through HTTP. It does
  not claim seamless cross-instance audio or transcript resumption.

Reference APIs: [ADK custom streaming server](https://github.com/google/adk-docs/blob/main/examples/python/snippets/streaming/adk-streaming-ws/app/main.py),
[Live configuration](https://github.com/google/adk-docs/blob/main/docs/live/configuration.md).

## Seven-step status

| Step | Already implemented | Remaining evidence/work |
| --- | --- | --- |
| 1. Consolidate FastAPI | Docker and local launchers now use `app.main:app`. The old webhook entry point is a compatibility import of that same app; no webhook or outbound send routes. | Build/run the deployment image against the selected hosted services. |
| 2. Separate business logic | New transport-neutral tools reuse existing candidate schema, validator, confirmation boundary and PostgreSQL adapter. Merchant identity is captured by server closures; no phone lookup in live tools. Added exact revision validation to confirmation and locked SQL cancellation. | Legacy WhatsApp orchestrator, formatter, config compatibility fields, importer and historical phone schema remain as unused legacy source. Archive/delete them with corresponding obsolete tests and a reviewed data migration, not by erasing ledger history. |
| 3. Define contract | Version 1 native WebSocket protocol below, typed bounded commands and documented recovery behavior. | Later frontend consumes this contract; do not add Axios, TanStack Query or Socket.IO now. |
| 4. Live connection | ADK agent/runner/queue/session, concurrent input and event/output tasks, native VAD, audio/transcripts, interruption notifications, bounded buffers, idle/session limits and cleanup. ADK pinned at 2.16.0; lifecycle and tool declaration checked locally. | A real model connection is NOT verified: `GEMINI_LIVE_MODEL` is unset. Confirm API backend, actual model and region. Device microphone/playback, camera frames, latency/usage instrumentation and transparent reconnect remain unverified/unimplemented. |
| 5. Business operations | Model can stage a candidate and query inventory; cannot post. Client confirm/cancel uses shared confirmation service with exact revision and request ID; existing ledger posting/invoice download retained. | Verify real speech → proposal → review → explicit confirmation → SQL → PDF. Existing blank-start/variant matching, stock-policy issues, durable PDF worker and reversal scope remain separate backend gaps from the handoff. |
| 6. Remove WhatsApp | Active entry point/transport and deployment secret requirements removed. Runtime no longer initializes Meta service or exposes `/webhook` or `/api/v1/send`. Retired config no longer fetches Meta secrets from cloud. | Source/schema/legacy-test deletion is not complete (see step 2). No claim that every WhatsApp string was removed. |
| 7. Test and deploy | Offline affected suite and bounded model probe script added; deployment script targets a clean exact commit and no-traffic revision without Meta requirements. | Real model probe, database integration of the live path, full legacy-test reconciliation, image build, real OAuth, hosted WebSocket, load/disconnect tests, and rollout remain pending. No cloud resources deployed or provisioned in this work. |

Identity, guided onboarding, Google `sub`, optional phone and persistent session
work were already committed before this migration. Their frontend is untouched.

## WebSocket protocol v1

Authenticate with the existing completed signed dashboard session and exact
allowlisted Origin. No merchant ID supplied by a client or model authorizes access.
Open `wss://HOST/api/v1/voice/live`; receive `session.ready` containing the
conversation ID and format contract. An unset model returns `LIVE_NOT_CONFIGURED`.

Input: binary signed 16-bit little-endian mono PCM at 16 kHz (at most 32,000
bytes/frame, even byte count), plus JSON commands:

```json
{"type":"text","text":"Sold two shirts"}
{"type":"audio.end"}
{"type":"candidate.confirm","candidate_id":"ID","revision":"REVIEWED_HASH","request_id":"STABLE_INTENT_ID"}
{"type":"candidate.cancel","candidate_id":"ID","revision":"REVIEWED_HASH","request_id":"STABLE_INTENT_ID"}
{"type":"session.end"}
```

`audio.end` flushes an intentionally stopped/muted audio stream. VAD handles normal
speech boundaries. Audio/transcripts go through ADK; client confirmation commands
never pass through the model. No commit tool is offered to the LLM.

Output JSON types: `session.ready`, `transcript` (user/agent and finished flag),
`audio.interrupted`, `turn.complete`, `candidate.updated`, `candidate.result`,
`error`. `audio` JSON metadata is immediately followed by one binary PCM frame;
metadata carries the provider audio MIME/rate (the ready contract expects 24 kHz).
A single writer serializes messages and binary frames. Clients must clear queued
playback on interruption and never automatically resend confirmation with a new ID.

Limits: 64 input queue entries, 32 output entries, 60 seconds without client input,
300 seconds per session, 9.6 MB maximum input PCM, 10-second output send deadline.
Use the 32 KB Uvicorn frame cap from Docker/local launchers. SDK input buffer
capacity currently uses a pinned/tested ADK internal field; revisit on ADK upgrades.

On disconnect or ambiguous commit failure, fetch durable candidates/transactions
before retrying. Preserve the same intent ID and revision when a confirmation is
retried. SQL idempotency, not a socket acknowledgement, determines whether money
was posted. A canceled socket cannot guarantee a running SQL thread was aborted.

## Next execution order

1. Configure the selected model/API backend and project/region (no guessed model).
   For Gemini Developer API, ADK uses the configured `GEMINI_API_KEY`. For Vertex,
   set `GOOGLE_GENAI_USE_VERTEXAI=true`; the model client uses configured
   `GCP_PROJECT_ID` and `GCP_REGION` plus ADC/service identity.
2. Run the bounded probe (maximum 20 seconds, may incur usage):
   `PYTHONPATH=. python scripts/check_live_agent.py`. It must return
   `LIVE_AUDIO_RECEIVED`; an unset model currently returns `NOT_CONFIGURED`.
3. Add a real PostgreSQL live-path test and verify model-proposed facts cannot
   bypass validation, stale revisions, ownership or idempotent posting.
4. Reconcile/archive legacy modules/tests; review phone FK/data migration on a
   copy before deleting legacy columns/tables. Keep stock/ledger history intact.
5. Build image, deploy a reviewed clean commit to an existing no-traffic backend
   revision, verify OAuth + WebSocket + reconnect + invoice recovery there.
   Deployment needs explicit project/service/SQL identity, OAuth client/origin,
   secrets and storage configuration. These are not established by API enablement.
6. After backend acceptance/deployment, wait for an explicit frontend request.
   That work supplies PCM capture/playback, local barge-in, transcript/review UI,
   and HTTP state synchronization using the chosen frontend libraries.
