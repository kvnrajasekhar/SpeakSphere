# Dashboard identity and session contract

Google `sub` is the hosted login key. Email and optional E.164 phone are contact
attributes. Google verification uses the configured web client ID as audience;
there is no `test:` credential bypass. See [Google's backend authentication guide](https://developers.google.com/identity/sign-in/web/backend-auth).

## HTTP contract

All routes are under `/api/v1/auth`. Validation failures use the existing
`{"detail":"Invalid request"}` response with status 422. Authentication failures
are 401, unauthorized origin/CSRF/tenant access is 403, uniqueness conflicts are
409, and unavailable account storage is 503. No successful onboarding response
is issued before the database transaction commits.

| Route | Input and result |
| --- | --- |
| `GET /config` | Public Google client ID and `development_login_enabled`; never credentials. |
| `GET /onboarding` | Starts/resumes the signed-cookie journey and returns `OnboardingProgress` plus a CSRF token, including before sign-in. |
| `POST /onboarding` | Exactly `{step, value}` for one language, name, business name, or phone answer. Requires CSRF. Rejects out-of-order steps and additional fields. Only the final phone/skip step creates the merchant. |
| `POST /google` | `{credential, preferred_language?, script_preference?}`. Verifies Google token and looks up approved merchant by `sub`. Known owner keeps the same merchant UUID, including when email changes. New owner receives an incomplete session. |
| `POST /onboard` | Existing profile API retained for compatibility and the account settings editor. Requires Google session and CSRF. The new first-use UI sends one answer at a time to `/onboarding`; its last step reuses this validated persistence path. Blank/null phone becomes SQL NULL. Existing tax/invoice metadata is preserved. |
| `GET /session` | Session fields: merchant ID, email, name, business name, picture, optional phone as empty string, onboarding flag, CSRF token, language, script, and `auth_provider` (`google` or `development`). |
| `GET /settings` | Reads the approved account's language/script preferences. Development identity reads its session. |
| `POST /settings` | Replaces language/script preferences. Requires completed session and CSRF. Repeating the same values is safe. Development identity changes only its session, without changing the shared demo tenant. |
| `POST /login` | Development-only configured username/password. Disabled in production, even if credentials are accidentally configured. |
| `POST /logout` | Requires session CSRF, including during incomplete onboarding; clears browser cookie. |

The guided onboarding offers English, Hindi, Telugu, and Tamil. Its first screen
asks only for language. The next screen provides localized Google sign-in, then
name, business name, and optional phone each occupy their own screen. The writing
script is inferred (`Latin`, `Devanagari`, `Telugu`, or `Tamil`); it is not another
onboarding question. Prompts, hints, buttons, validation feedback, and speech
fallback notices are localized. The existing dashboard beyond onboarding is not
localized by this change. Preferences are loaded from PostgreSQL at Google login; use
`GET /settings` to refresh changes from another session.

`OnboardingProgress.step` is `language`, `sign_in`, `name`, `business_name`,
`phone_number`, or `complete`. Each successful answer is saved in the existing
signed session cookie. Refresh resumes the next unanswered screen, and Back lets
the merchant edit earlier answers. Partial answers never create a merchant or
authorize dashboard/ledger access. Changing Google owners discards the prior
owner's name/business/phone draft while retaining the language choice. The same
owner can retry sign-in without losing their draft. Successful completion clears
the draft and returns the completed `SessionResponse` in `progress.session`.
Retrying the same final phone/skip after completion returns that session without
another write; a failed database commit stays on the phone step for retry.

The browser uses [Web Speech synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis/getVoices)
with a voice matching the selected language. It cancels the previous prompt when
advancing, supports replay/mute, and retries when browser voices load. If a voice
is unavailable or playback is blocked, the localized text and a localized notice
remain available; typing, skipping phone, and continuing still work. Guaranteed
audio on devices without the language voice would require a separate hosted TTS
fallback. These checks do not establish real device audio quality.

Google/profile responses retain the typed `SessionResponse` model. Retrying creation resolves the same
subject; simultaneous duplicate creates may return 409 and require sign-in
again. Profile updates replace the supplied profile/preference values.

## Cookies, CSRF, WebSockets

The existing Starlette signed cookie is HttpOnly, SameSite=Lax with Google
sign-in (Strict for local demo-only configuration), and Secure in production.
`DASHBOARD_SESSION_MAX_AGE` defaults to 30 days in seconds and can be configured
from 1 hour to 90 days. Production startup requires a stable session secret with
at least 32 characters. Old sessions without an auth provider must sign in again.
The cookie is signed, not encrypted; do not put credentials or private ledger
facts in it. See [Starlette session middleware](https://www.starlette.io/middleware/#sessionmiddleware).

Mutations require `X-CSRF-Token`; supplied Origin headers must exactly match
`TRUSTED_ORIGINS`. Google and development login validate supplied Origin before
creating a session. Logout now uses the same CSRF-aware frontend client as other
mutations, and a failed logout stays visible instead of claiming success.

The reusable `dashboard_websocket_identity` dependency requires the signed
completed session and an exact, nonempty Origin before a socket is accepted.
Query parameters never authorize a merchant. The Live route in area 5 must use
this dependency and bound socket lifetime/reconnects; no Live route is added here.

The existing cookie session design has no server-side session revocation store:
logout clears the browser cookie, while a previously copied cookie remains valid
until expiry. Rotate the signing secret for emergency global revocation. A
per-session revocation system is separate work if required before launch.

## Existing accounts and schema

Use the fresh-install schema selected in TASK_LOG.md. It already contains
nullable unique `google_sub`, optional unique phone, preferences, and dashboard
actor columns/policies. No older database is upgraded by application startup.

Before moving an existing legacy account to Google login:

1. Back up the database and review the chosen merchant UUID and its ledger.
2. Verify the intended owner's real Google ID token against this application's
   client ID and obtain `sub` from the verified result. Never derive it from email
   or phone. Do not log the token.
3. Using the authorized administration connection, bind only that explicitly
   reviewed row, preserving its UUID:

   ```sql
   BEGIN;
   UPDATE merchants SET google_sub = :'verified_sub'
   WHERE id = :'reviewed_merchant_id'::uuid AND google_sub IS NULL
   RETURNING id;
   -- Require exactly one returned row; otherwise ROLLBACK and investigate.
   COMMIT;
   ```

4. Verify the Google login returns that UUID and that historic row counts and
   balances are unchanged. Duplicate subject/phone claims fail uniqueness checks.

No email/phone matching or automatic merge is performed. Reconcile legacy rows
before enabling registration on a database containing unlinked accounts; an
unlinked legacy account is not automatically discovered by Google sign-in.
Legacy phone transports/tables remain for later area 9 cleanup. Dashboard
staging, review, confirm, cancel, and confirmation-source rows use merchant actor
IDs and do not require a phone. Historical phone foreign keys still protect legacy
records; changing a contact referenced by those records needs a reviewed legacy
migration rather than rewriting immutable history.

## Local verification

Run `python -m pytest tests/test_identity_sessions.py tests/test_application_security.py
tests/test_runtime_error_handling.py tests/test_confirmation.py
tests/test_dashboard_endpoints.py tests/test_config.py -q` as a single command.

For real database checks, install the schema into a disposable PostgreSQL 17
instance and grant a dedicated non-owner/non-BYPASSRLS login normal table access.
Set `IDENTITY_TEST_DATABASE_URL` to that login's DSN and run
`python -m pytest tests/test_identity_postgres.py -q`. The tests refuse a superuser
or BYPASSRLS login. Run `tests/sql/postgres_schema_checks.sql` in a separate fresh
database. No live Google or cloud call is made by these tests.

Hosted acceptance still requires real Google sign-in with the deployed OAuth
client and exact HTTPS origin. The development identity is not a public judge
sandbox; bounded hosted judge access remains a separate delivery decision.
