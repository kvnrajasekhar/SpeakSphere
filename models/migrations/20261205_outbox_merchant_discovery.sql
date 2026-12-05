-- Versioned migration: add RLS-safe pending merchant discovery for shared outbox worker.
BEGIN;

CREATE INDEX IF NOT EXISTS committed_events_merchant_pending_idx
    ON committed_events(merchant_id, available_at, id)
    WHERE status IN ('PENDING', 'FAILED', 'PROCESSING');

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = current_schema() AND tablename = 'merchants' AND policyname = 'merchant_outbox_discovery'
    ) THEN
        CREATE POLICY merchant_outbox_discovery ON merchants FOR SELECT USING (
            is_approved
            AND current_setting('app.outbox_discovery', true) = '1'
            AND current_user = (
                SELECT r.rolname FROM pg_catalog.pg_roles r
                JOIN pg_catalog.pg_class c ON c.relowner = r.oid
                WHERE c.oid = 'merchants'::regclass
            )
        );
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = current_schema() AND tablename = 'committed_events' AND policyname = 'outbox_discovery_scope'
    ) THEN
        CREATE POLICY outbox_discovery_scope ON committed_events FOR SELECT USING (
            current_setting('app.outbox_discovery', true) = '1'
            AND current_user = (
                SELECT r.rolname FROM pg_catalog.pg_roles r
                JOIN pg_catalog.pg_class c ON c.relowner = r.oid
                WHERE c.oid = 'committed_events'::regclass
            )
            AND EXISTS (SELECT 1 FROM merchants m WHERE m.id = merchant_id AND m.is_approved)
        );
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = current_schema() AND tablename = 'projection_outbox' AND policyname = 'outbox_discovery_scope'
    ) THEN
        CREATE POLICY outbox_discovery_scope ON projection_outbox FOR SELECT USING (
            current_setting('app.outbox_discovery', true) = '1'
            AND current_user = (
                SELECT r.rolname FROM pg_catalog.pg_roles r
                JOIN pg_catalog.pg_class c ON c.relowner = r.oid
                WHERE c.oid = 'projection_outbox'::regclass
            )
            AND EXISTS (SELECT 1 FROM merchants m WHERE m.id = merchant_id AND m.is_approved)
        );
    END IF;
END $$;

CREATE OR REPLACE FUNCTION discover_pending_outbox_merchants(p_limit integer DEFAULT 100)
RETURNS TABLE(merchant_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    row_rec record;
    bounded_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 100), 1001));
BEGIN
    PERFORM set_config('app.outbox_discovery', '1', true);
    FOR row_rec IN
        SELECT m.id
        FROM merchants m
        WHERE m.is_approved
          AND (
              EXISTS (
                  SELECT 1 FROM committed_events e
                  WHERE e.merchant_id = m.id
                    AND e.event_type = 'INVOICE_PDF_REQUESTED'
                    AND e.available_at <= now()
                    AND (
                        e.status IN ('PENDING', 'FAILED')
                        OR (e.status = 'PROCESSING' AND (e.lease_until IS NULL OR e.lease_until < now()))
                    )
              )
              OR EXISTS (
                  SELECT 1 FROM projection_outbox p
                  WHERE p.merchant_id = m.id
                    AND p.delivered_at IS NULL
              )
          )
        ORDER BY m.created_at, m.id
        LIMIT bounded_limit
    LOOP
        merchant_id := row_rec.id;
        RETURN NEXT;
    END LOOP;
    PERFORM set_config('app.outbox_discovery', '', true);
END;
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'speaksphere_app') THEN
        GRANT EXECUTE ON FUNCTION discover_pending_outbox_merchants(integer) TO speaksphere_app;
    END IF;
END $$;

COMMIT;
