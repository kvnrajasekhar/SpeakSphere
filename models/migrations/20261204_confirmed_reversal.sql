BEGIN;
ALTER TABLE inventory_movements DROP CONSTRAINT IF EXISTS inventory_movements_movement_type_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_movement_type_check
    CHECK (movement_type IN ('OPENING_STOCK','PRODUCTION_ADD','SALE_DEDUCT',
        'PURCHASE_ADD','RETURN_ADD','ADJUSTMENT','REVERSAL'));
CREATE UNIQUE INDEX IF NOT EXISTS one_reversal_per_transaction
    ON transactions(merchant_id,reversal_of_id) WHERE reversal_of_id IS NOT NULL;

CREATE OR REPLACE FUNCTION check_reversal_compensation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original transactions; projection text; expected text; actual text; differs boolean;
BEGIN
    IF NEW.intent<>'REVERSAL' THEN RETURN NULL; END IF;
    SELECT * INTO STRICT original FROM transactions WHERE merchant_id=NEW.merchant_id AND id=NEW.reversal_of_id;
    IF original.intent NOT IN ('SALE_INVOICE','UDHAAR_COLLECTION','PRODUCTION_LOG')
       OR (NEW.party_id,NEW.currency,NEW.subtotal,NEW.tax_amount,NEW.discount_amount,NEW.amount_paid,NEW.credit_amount)
       IS DISTINCT FROM (original.party_id,original.currency,original.subtotal,original.tax_amount,
           original.discount_amount,original.amount_paid,original.credit_amount)
       OR NOT EXISTS(SELECT 1 FROM transaction_candidates c WHERE c.merchant_id=NEW.merchant_id AND c.id=NEW.candidate_id
           AND c.extracted_snapshot->>'reversal_of_id'=NEW.reversal_of_id::text) THEN
        RAISE EXCEPTION 'Reversal must match its approved original transaction';
    END IF;
    FOREACH projection IN ARRAY ARRAY[
        'SELECT product_id,variant_id,-quantity_delta AS quantity_delta FROM inventory_movements',
        'SELECT party_id,balance_type,-amount_delta AS amount_delta FROM party_balance_movements',
        'SELECT party_id,CASE direction WHEN ''RECEIVED'' THEN ''PAID'' ELSE ''RECEIVED'' END AS direction,method,amount,currency FROM payments'
    ] LOOP
        expected := projection || format(' WHERE merchant_id=%L AND transaction_id=%L',NEW.merchant_id,original.id);
        actual := replace(replace(replace(projection,'-quantity_delta AS quantity_delta','quantity_delta'),
            '-amount_delta AS amount_delta','amount_delta'),
            'CASE direction WHEN ''RECEIVED'' THEN ''PAID'' ELSE ''RECEIVED'' END AS direction','direction')
            || format(' WHERE merchant_id=%L AND transaction_id=%L',NEW.merchant_id,NEW.id);
        EXECUTE format('SELECT EXISTS((%s EXCEPT ALL %s) UNION ALL (%s EXCEPT ALL %s))',expected,actual,actual,expected) INTO differs;
        IF differs THEN RAISE EXCEPTION 'Reversal components must exactly compensate original'; END IF;
    END LOOP;
    IF EXISTS(SELECT 1 FROM inventory_movements WHERE merchant_id=NEW.merchant_id AND transaction_id=NEW.id AND movement_type<>'REVERSAL') THEN
        RAISE EXCEPTION 'Undo inventory must use REVERSAL movements';
    END IF;
    expected := format('SELECT l.account_code,l.account_name,l.credit AS debit,l.debit AS credit FROM journal_lines l
        JOIN journal_entries e ON e.merchant_id=l.merchant_id AND e.id=l.journal_entry_id
        WHERE e.merchant_id=%L AND e.transaction_id=%L',NEW.merchant_id,original.id);
    actual := format('SELECT l.account_code,l.account_name,l.debit,l.credit FROM journal_lines l
        JOIN journal_entries e ON e.merchant_id=l.merchant_id AND e.id=l.journal_entry_id
        WHERE e.merchant_id=%L AND e.transaction_id=%L',NEW.merchant_id,NEW.id);
    EXECUTE format('SELECT EXISTS((%s EXCEPT ALL %s) UNION ALL (%s EXCEPT ALL %s))',expected,actual,actual,expected) INTO differs;
    IF differs THEN RAISE EXCEPTION 'Reversal journal must exactly compensate original'; END IF;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS reversal_compensation_check ON transactions;
CREATE CONSTRAINT TRIGGER reversal_compensation_check AFTER INSERT ON transactions
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_reversal_compensation();
COMMIT;
