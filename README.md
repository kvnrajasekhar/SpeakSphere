# SpeakSphere

SpeakSphere is a merchant transaction prototype for Indian MSMEs. The current application accepts text and uploaded media, uses Gemini to propose transaction candidates, and requires a merchant to review and confirm a candidate before PostgreSQL posting. The React dashboard shows transactions, balances, and inventory; a confirmed sale can produce a basic PDF invoice.

The planned first milestone is a live voice sale with automatic product and variant detection, a visible stock change, exact candidate confirmation, and a basic invoice. **That journey is not implemented yet.** The repository still contains legacy transport and phone-scoped onboarding code. The development handoff in the adjacent `Ideation` folder records the agreed target and open decisions.

## Current behavior

- PostgreSQL is the local ledger backend. A Firestore adapter remains for legacy regression checks.
- Sale, payment, journal, and inventory records are posted together after candidate confirmation. Repeating confirmation returns the recorded result.
- Inventory is tracked per product. There is no `product_variants` table or browser live-audio session.
- The PDF is a **basic invoice** generated after commit; it is not a certified GST invoice or KMS-signed document.
- A sale from a blank catalog or without prior positive stock is currently held, including under `WARN_ALLOW`. The planned negative-stock warning policy needs implementation.

[Recorded checks and limits](docs/TESTING.md) describe the previous local verification. They do not establish that this checkout or a hosted deployment currently passes.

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
