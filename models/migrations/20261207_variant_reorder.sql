BEGIN;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema='public' AND table_name='product_variants' AND column_name='reorder_level') THEN
        ALTER TABLE product_variants ADD COLUMN reorder_level numeric(18,3) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0);
        UPDATE product_variants v SET reorder_level=p.reorder_level FROM products p
        WHERE p.merchant_id=v.merchant_id AND p.id=v.product_id;
    END IF;
END $$;
CREATE OR REPLACE FUNCTION create_default_variant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO product_variants(merchant_id,product_id,variant_code,label,unit,default_unit_price,reorder_level)
    VALUES(NEW.merchant_id,NEW.id,'DEFAULT',NEW.product_name,NEW.unit,NEW.default_unit_price,NEW.reorder_level);
    RETURN NEW;
END $$;
COMMIT;
