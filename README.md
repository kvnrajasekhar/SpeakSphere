# SpeakSphere

SpeakSphere is a merchant transaction and inventory assistant for Indian MSMEs. The application supports live bidirectional voice and photo chat (Gemini Live via ADK/WebSocket), deterministic business validation, explicit merchant review and confirmation, and atomic PostgreSQL posting. The React dashboard shows transactions, balances, inventory variants, and durable basic PDF invoices.

## Current behavior

- **PostgreSQL ledger:** PostgreSQL is the primary ledger backend (`models/postgres_schema.sql` + `models/migrations/`). A Firestore adapter remains for legacy emulator checks.
- **Live voice & photo chat:** Authenticated browser sessions connect over `/api/v1/voice/live` (`app/api/v1/live_endpoints.py`, `app/services/live_agent.py`) to stream PCM audio, text, and JPEG photos into one conversation.
- **Variant-aware inventory:** Products are tracked per variant (`product_variants` + `variant_inventory_balances`) with brand/type resolution, reorder thresholds, and revision-checked edits.
- **Negative-stock policy:** `BLOCK_NEGATIVE` blocks sales with insufficient stock; `WARN_ALLOW` surfaces explicit stock warnings and requires owner confirmation before posting.
- **Atomic posting & undo:** Sale, payment, journal, and inventory movements commit together after explicit confirmation with revision checks. The latest unreversed transaction can be undone via a staged reversal.
- **Basic PDF invoice:** Confirmed sales enqueue durable PDF generation (`app/services/invoice_worker.py`, `/api/v1/workflow/invoices/*`); it is a **basic invoice**, not a certified GST invoice or KMS-signed document.

[Recorded checks and limits](docs/TESTING.md) and [TASK_LOG.md](TASK_LOG.md) distinguish local verification from hosted Cloud Run / Cloud SQL deployment checks.

## Local setup

Use Python 3.11+, Node.js 20+, and PostgreSQL 17+. Work from this repository root. Create an isolated database and apply [the schema](models/postgres_schema.sql); follow [PostgreSQL setup](docs/POSTGRES_MIGRATION.md) for role and tenant configuration. Put local credentials in an ignored `.env` or the process environment, using [.env.example](.env.example) as a list of settings.

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
(cd dashboard && npm ci && npm run build)
```

On the prepared development Mac, `scripts/run_postgres_demo.py` launches the local dashboard after `DATABASE_URL` points to the isolated local database and `POSTGRES_DEMO_PHONE` identifies the legacy seeded demo merchant. Open `http://127.0.0.1:8180/dashboard/`. [DEMO.md](DEMO.md) has the existing walkthrough. New Google accounts use verified subject identity and optional contact phone; see [identity/session setup and legacy-account reconciliation](docs/IDENTITY_AND_SESSIONS.md). Password demo entry is local development only.

## Transaction path

```mermaid
flowchart LR
    Input[Text or uploaded media] --> Extract[Gemini proposal]
    Extract --> Validate[Deterministic validation]
    Validate --> Candidate[Persisted candidate]
    Candidate --> Review[Merchant review and confirmation]
    Review --> Commit[Atomic PostgreSQL posting]
    Commit --> Inventory[Inventory and dashboard]
    Commit --> PDF[Basic PDF invoice]
```

Missing facts lead to clarification of the same candidate. `ACCEPTED` means ready for confirmation; only `COMMITTED` changes the ledger. PDF failure leaves the committed sale intact and needs a retry.

## Code map

| Location | Responsibility |
| --- | --- |
| [webhook_service](webhook_service) | FastAPI entry point and current transport |
| [app/api/v1](app/api/v1) | Dashboard, extraction, confirmation, and admin routes |
| [app/pipeline.py](app/pipeline.py) | Input, extraction, and validation pipeline |
| [app/services](app/services) | Confirmation, posting, ledger adapters, speech, and identity |
| [models](models) | Candidate models and PostgreSQL schema |
| [inventory](inventory) and [parties](parties) | Existing domain services |
| [pdf_service](pdf_service) | PDF rendering and artifact storage |
| [dashboard](dashboard) | React/Vite merchant interface |
| [tests](tests) | Application, SQL, and emulator checks |

See the [documentation index](docs/README.md) for setup, API contracts, testing, and deployment notes.
