-- Owner-set limits on the new credit one customer may take per day and per month. NULL means no limit.
ALTER TABLE merchants
    ADD COLUMN IF NOT EXISTS daily_credit_limit numeric(18,2) CHECK (daily_credit_limit >= 0),
    ADD COLUMN IF NOT EXISTS monthly_credit_limit numeric(18,2) CHECK (monthly_credit_limit >= 0);
