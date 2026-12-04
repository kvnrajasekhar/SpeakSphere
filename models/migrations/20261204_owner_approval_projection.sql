BEGIN;
CREATE TABLE IF NOT EXISTS owner_approvals (
    merchant_id uuid NOT NULL REFERENCES merchants(id),
    candidate_id uuid NOT NULL,
    snapshot_sha256 text NOT NULL,
    policy_digest text NOT NULL,
    reasons jsonb NOT NULL,
    approved_by uuid NOT NULL REFERENCES merchants(id),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (merchant_id,candidate_id,snapshot_sha256,policy_digest),
    FOREIGN KEY (merchant_id,candidate_id) REFERENCES transaction_candidates(merchant_id,id),
    CHECK (approved_by=merchant_id), CHECK (jsonb_array_length(reasons)>0)
);
CREATE TABLE IF NOT EXISTS projection_outbox (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    merchant_id uuid NOT NULL REFERENCES merchants(id),
    document_path text NOT NULL,
    payload jsonb NOT NULL,
    payload_digest text NOT NULL,
    delivered_at timestamptz,
    attempts integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (merchant_id,document_path,payload_digest)
);
CREATE INDEX IF NOT EXISTS projection_pending_idx ON projection_outbox(merchant_id,sequence) WHERE delivered_at IS NULL;
ALTER TABLE owner_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE owner_approvals FORCE ROW LEVEL SECURITY;
ALTER TABLE projection_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE projection_outbox FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='owner_approvals' AND policyname='merchant_scope') THEN
    CREATE POLICY merchant_scope ON owner_approvals USING (merchant_id=nullif(current_setting('app.merchant_id',true),'')::uuid)
    WITH CHECK (merchant_id=nullif(current_setting('app.merchant_id',true),'')::uuid AND approved_by=merchant_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='projection_outbox' AND policyname='merchant_scope') THEN
    CREATE POLICY merchant_scope ON projection_outbox USING (merchant_id=nullif(current_setting('app.merchant_id',true),'')::uuid)
    WITH CHECK (merchant_id=nullif(current_setting('app.merchant_id',true),'')::uuid);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='owner_approvals'::regclass AND tgname='immutable_owner_approval') THEN
    CREATE TRIGGER immutable_owner_approval BEFORE UPDATE OR DELETE ON owner_approvals FOR EACH ROW EXECUTE FUNCTION reject_financial_mutation();
  END IF;
END $$;
COMMIT;
