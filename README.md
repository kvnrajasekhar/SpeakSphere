# SpeakSphere

SpeakSphere is a voice-first bookkeeping assistant for small shops in India. The owner speaks, types or shows a photo in English, Telugu or Hindi. SpeakSphere prepares the sale, payment or stock entry, asks for anything that is missing, and saves it only after the owner confirms.

It is made for shops that sell on udhaar (customer credit), take split cash and UPI payments, and keep their records in a notebook or from memory.

## What it does

### Sales and customer credit

- **Sales by voice, text or photo:** record items, price, discount, and cash, UPI, bank or credit payments in one conversation.
- **Customer balances:** see what each customer owes and record repayments.
- **Customers with the same name:** a phone number keeps two people called Ravi apart. The assistant asks which one before it records credit, and the owner can edit the number later.
- **Credit limits:** the owner sets daily and monthly credit limits per customer. A sale over a limit waits for the owner's separate approval.
- **Invoice when you need it:** a sale is saved without one. When a buyer asks, now or later, check the name to print, preview the invoice, and generate a PDF to download or share. It is not a certified GST invoice.
- **Undo:** reverse the latest saved entry. The original record stays in the ledger.

### Stock

- **Supplier bill to stock:** photograph a supplier's bill and SpeakSphere reads the items, asks for missing details, converts boxes to pieces, and prepares one stock entry. It blocks a supplier's bill number that was already added.
- **Stock by brand or type:** each one has its own unit, selling price, purchase cost and low-stock level.
- **Stock warnings:** see low stock and shortages before confirming. The shop's setting decides whether a sale without enough stock is blocked or only warned about.

### Daily overview

- **Business summary by voice:** ask "How is business today?" to hear sales, money received, credit given and items to restock.
- **Risk alerts:** see customers over or near their credit limit, items sold below cost, and possible duplicate sales. **Explain with SpeakSphere Agent** says why each alert matters and suggests a next step.
- **Chat that continues:** the conversation stays after a page reload, and a waiting draft can still be changed.
- **Dashboard:** transactions, balances, stock and invoices in English, Telugu and Hindi, on phone and desktop.

## How your records stay safe

- **Nothing is saved without confirmation.** The assistant only prepares drafts.
- **Everything is saved together.** The sale, payment, customer balance and stock change are all saved, or none are.
- **Each shop's data is separate,** enforced by PostgreSQL row-level security.
- **Alerts come from the ledger.** Database queries find the risks. The AI only explains them, and customer names are replaced with labels first.

SpeakSphere does not record shop expenses or what the shop owes its suppliers, so it does not report profit.

## Built with

| Part | Technology |
| --- | --- |
| Live voice and photo chat | `gemini-3.8-live` with Google's Agent Development Kit |
| Risk alert explanations | `gemini-4-carbon` |
| Backend | FastAPI on Cloud Run |
| Ledger | PostgreSQL on Cloud SQL |
| Invoice files | Cloud Storage |
| Dashboard | React and Vite |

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
    Input[Voice, text or photo] --> Extract[Gemini proposal]
    Extract --> Validate[Deterministic validation]
    Validate --> Candidate[Persisted candidate]
    Candidate --> Review[Merchant review and confirmation]
    Review --> Commit[Atomic PostgreSQL posting]
    Commit --> Inventory[Inventory and dashboard]
    Commit --> PDF[Basic PDF invoice, when asked]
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
