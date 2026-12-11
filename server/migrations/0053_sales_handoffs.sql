-- What Sales promised a customer (docs/sales-handoff.md).
--
-- sales_handoffs: one row per sales call written down. It belongs to a customer, named by their
-- Launch27 customer id or their support contact (reads match on either, so it follows the person
-- when a contact is linked to Launch27 later), and can name the booking that was sold.
-- Deleting is soft (deleted_at, deleted_by). Kept in the platform only: nothing goes to Launch27.
CREATE TABLE IF NOT EXISTS sales_handoffs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contact_id bigint REFERENCES contacts(id) ON DELETE SET NULL,
  l27_customer_id bigint,
  l27_booking_id bigint,
  call_at timestamptz,                         -- when the sales call was
  sales_rep text,
  cleaners_promised text,                      -- '1' | '2' | '3+'
  scope jsonb NOT NULL DEFAULT '[]',           -- what was promised: ["inside_oven", "baseboards", ...]
  arrangement text,                            -- price_locked | specific_cleaner | arrival_time | first_clean_discount | other
  notes text CHECK (notes IS NULL OR char_length(notes) <= 500),
  source text NOT NULL DEFAULT 'platform',     -- platform | sales_hub (a later feed)
  source_id text,                              -- the feed's own id: one row per sales record, ever
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_by bigint REFERENCES users(id) ON DELETE SET NULL,
  deleted_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS sales_handoffs_source ON sales_handoffs (source_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_handoffs_customer ON sales_handoffs (l27_customer_id) WHERE l27_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_handoffs_contact ON sales_handoffs (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_handoffs_booking ON sales_handoffs (l27_booking_id) WHERE l27_booking_id IS NOT NULL;
