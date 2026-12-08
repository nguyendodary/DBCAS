-- Plan history for the Free/Pro API: whether a row is a first purchase or a
-- renewal, and when Pro was switched back to Free (closing its window).
ALTER TABLE pro_purchase ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'purchase';
ALTER TABLE pro_purchase ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pro_purchase'::regclass AND conname = 'pro_purchase_kind_check'
  ) THEN
    ALTER TABLE pro_purchase ADD CONSTRAINT pro_purchase_kind_check
      CHECK (kind IN ('purchase', 'renewal'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pro_purchase'::regclass AND conname = 'pro_purchase_cancelled_check'
  ) THEN
    ALTER TABLE pro_purchase ADD CONSTRAINT pro_purchase_cancelled_check
      CHECK (cancelled_at IS NULL OR cancelled_at >= purchased_at);
  END IF;
END $$;
