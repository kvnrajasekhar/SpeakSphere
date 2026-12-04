-- Versioned migration: add server-side session revocation, migration tracking,
-- and retire obsolete WhatsApp phone-onboarding tables while preserving all financial data.
BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS session_revocations (
    session_id text PRIMARY KEY CHECK (btrim(session_id) <> ''),
    merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    revoked_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS session_revocations_expiry_idx
    ON session_revocations (expires_at);

ALTER TABLE session_revocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_revocations FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'session_revocations' AND policyname = 'merchant_scope'
    ) THEN
        CREATE POLICY merchant_scope ON session_revocations
            USING (merchant_id = nullif(current_setting('app.merchant_id', true), '')::uuid
                   AND EXISTS (SELECT 1 FROM merchants m WHERE m.id = merchant_id AND m.is_approved))
            WITH CHECK (merchant_id = nullif(current_setting('app.merchant_id', true), '')::uuid
                        AND EXISTS (SELECT 1 FROM merchants m WHERE m.id = merchant_id AND m.is_approved));
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'speaksphere_app') THEN
        GRANT SELECT, INSERT, DELETE ON session_revocations TO speaksphere_app;
    END IF;
END $$;

-- Retire legacy WhatsApp phone-onboarding tables (financial tables remain untouched).
DROP TABLE IF EXISTS merchant_onboarding_events;
DROP TABLE IF EXISTS merchant_onboarding_sessions;

COMMIT;
