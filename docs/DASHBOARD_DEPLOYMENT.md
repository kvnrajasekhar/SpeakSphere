# Deployment requirements

The application has recorded local PostgreSQL verification. Cloud SQL connectivity, a reviewed Cloud Run revision, and GCS document delivery remain release checks.

## Container and entry point

The existing Dockerfile builds React/Vite assets, installs Python requirements, and serves the frontend/API from one FastAPI process:

```text
uvicorn webhook_service.main:app --host 0.0.0.0 --port ${PORT}
```

Where Docker is available, the build command is:

```bash
docker build -t speaksphere:local .
```

Container build and cloud deployment were outside the recorded local verification. The Vite build and Python application tests passed independently. `.dockerignore` excludes runtime environment files, credentials, private keys, virtual environments, and generated artifacts.

The existing `deploy.sh` supplies legacy GCP settings. Prepare explicit PostgreSQL, session, origin, and storage configuration below when deploying the corrected revision.

## Runtime configuration

| Area | Required configuration |
| --- | --- |
| Persistence | `DATABASE_BACKEND=postgres`, `DATABASE_URL` |
| Runtime | `ENVIRONMENT=production`; use the platform's `PORT` |
| Dashboard | `GOOGLE_CLIENT_ID`, stable `DASHBOARD_SESSION_SECRET` (32+ characters), optional `DASHBOARD_SESSION_MAX_AGE` (default 30 days). Development password login is disabled in production. |
| Browser access | `TRUSTED_ORIGINS` containing the exact public HTTPS origin |
| Extraction | AI Studio: `GEMINI_API_KEY`; Vertex: `GOOGLE_GENAI_USE_VERTEXAI=true` plus runtime credentials and project/location. Default model follows `EXTRACTOR_MODEL` (`gemini-3.8-flash`); `GEMINI_MODEL` overrides it. Fallback: `GEMINI_FALLBACK_MODEL` (`gemini-3.5-flash-lite`). |
| Service outbound | Separate `INTERNAL_SEND_TOKEN` |
| Invoice storage | `GCS_BUCKET_NAME` and storage/signing credentials |

Inject credentials through the team's deployment secret management. Keep environment files out of the image and credential values out of command logs.

Check `/health` for the deployed `default_model`. Existing `GEMINI_MODEL` overrides must be updated or removed when changing the extractor. A provider `404` means model availability/access must be checked for the configured project and location; do not restore the retired 2.5 fallback from the old task-log entry. Extraction logs include model and provider status code without request text or credentials. Verify both extraction and `/candidates/{id}/clarify` after deployment.

## Cloud SQL

The provided instance connection name is `speaksphere:asia-south1:speaksphere`. It identifies the instance. The application also needs a database name, database login, and configured authentication path. A Google-managed Cloud SQL service-agent email supplies infrastructure identity rather than database login credentials.

1. Install [the schema](../models/postgres_schema.sql) in the selected empty database.
2. Give the application a dedicated runtime role with the privileges described in [PostgreSQL setup](POSTGRES_MIGRATION.md).
3. Configure the approved Cloud SQL Auth Proxy/socket connection or direct TCP connection with `sslmode=verify-full` and its CA.
4. Reconcile existing merchant ownership using verified Google subjects before enabling registration. See [identity and sessions](IDENTITY_AND_SESSIONS.md). A bounded hosted judge sandbox is separate work.
5. Exercise the complete flow in the approved isolated database before production cutover.

Every application connection sets the trusted merchant context. Queries from a restricted login without `app.merchant_id` can legitimately return zero rows because of row-level security. Use the authorized merchant UUID when inspecting its data:

```sql
BEGIN;
SELECT set_config('app.merchant_id', 'APPROVED_MERCHANT_UUID', true);
SELECT intent, total_amount, amount_paid, credit_amount
FROM transactions
ORDER BY committed_at DESC;
COMMIT;
```

## Invoice storage

Cloud operation uses the configured GCS bucket when `INVOICE_LOCAL_ROOT` is unset. The runtime identity needs object upload/read access and signing capability for the existing V4 URL resolver. Verify an authenticated dashboard download.

Local filesystem storage is used by the development launcher. Persistent cloud storage must be configured for the deployed service. A signing/upload failure reports `PENDING_RETRY` and leaves the financial commit intact.

## Revision and security verification

Run these checks on the exact deployment intended for release:

- `GET /health` returns the intended `database_backend`. Confirm actual database reads/writes separately.
- `GET /openapi.json` contains the dashboard/extraction routes. `/api/v1/process-inbound` is absent.
- Anonymous dashboard requests fail, wrong-merchant access fails, and mutations require CSRF.
- The origin allowlist contains the deployed dashboard origin.
- An approved sale commits once, repayment preserves sales/stock, and invoice totals match committed amounts.
- A second merchant has independent records; cross-merchant requests fail.
- Build metadata and the team's release record identify the exact source commit and deployed revision.

A health response alone establishes process availability. The full checks establish application integration.


## Inventory catalog and stock corrections

Apply `models/migrations/20261207_variant_reorder.sql` with the existing migration identity **before deploying** this inventory version. It adds per-variant reorder levels, initially inherited from the product, and updates the default-variant creation trigger. It preserves ledger history and does not overwrite thresholds on a repeated application. The fresh-install schema includes the same change.

- `GET /api/v1/dashboard/inventory` returns one row per configured variant: existing `sku_id` (product ID), `variant_id`, `variant_label` (brand/type, including Unbranded), name, unit, stock, default selling price, optional purchase cost, reorder level, `below_reorder_level` and `revision`. A threshold is reached when stock is less than **or equal to** it.
- `POST /api/v1/dashboard/inventory/adjust` adds stock or records a signed `stock_adjustment`. New items/brands require `default_unit_price`; `unit_cost` is a separate optional purchase cost. Send `variant_id` for existing inventory and retain `request_id` across retries. Unknown request fields are rejected.
- `PATCH /api/v1/dashboard/inventory/{variant_id}` accepts `revision`, a stable `request_id`, and only the requested changes to `item_name`, `variant_label`, `default_unit_price`, `unit_cost`, `reorder_level` or absolute `current_stock`. Omitted fields are preserved. Only cost may be explicitly cleared with null. Editing a product name updates the shared name for its brands and retains the previous name as an alias.
- A stock edit computes its delta under the merchant lock and posts a confirmed, append-only inventory correction in the same PostgreSQL transaction as catalog edits. It never rewrites past movements or creates an invoice. Stale revisions and reused request IDs with different payloads return 409; missing/foreign variants return 404.
- A brand embedded in the item name resolves to an existing variant. An unknown brand attached to a known product returns `INLINE_BRAND_CONFIRMATION_REQUIRED` with the proposed base name and brand; the manual editor asks the merchant to review and resubmit those fields before creating it. A wholly new product still requires explicit brand/type or Unbranded.
- Technical proposal/session/request/transaction IDs and revision hashes remain internal; normal review cards omit reference panels, and voice instructions prohibit speaking them or raw tool JSON. Business invoice numbers remain visible.
- Product matching normalizes conservative singular/plural forms and known aliases. Similar spellings return explicit choices instead of creating or automatically selecting a SKU. Brand ambiguity returns choices; price alone does not select a brand.
- Candidate and workflow validation responses include `stock_warnings` with available/requested quantities, exact shortfall, projected stock, reorder threshold and `blocked`. `WARN_ALLOW` still reports shortages; blocking policy remains enforced at commit. Voice reads these warnings before confirmation. The dashboard asks for another review if a new shortage appears during confirmation revalidation.

Verify item creation with a selling price distinct from cost, three brands including Unbranded, singular/plural and typo queries, price/name/brand/reorder edits, downward stock correction, stale/repeated edits, and a sale crossing the exact threshold. Hosted OAuth, real Gemini speech and physical-device acceptance remain deployment checks.
