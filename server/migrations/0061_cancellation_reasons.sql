-- Cancellation reasons picked from the portal's list (docs/cancellation-reasons.md).
-- One row each time someone picks a reason: on the portal's Cancel (source 'portal', also written
-- to Launch27's reason field) or on Needs a reason (source 'review', for cancellations typed in
-- Launch27). The latest row for a booking, or for a client's cancellations that day, stands.
CREATE TABLE IF NOT EXISTS cancellation_reasons (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  booking_id bigint,                     -- the Launch27 booking cancelled (the first one, for a plan)
  customer_id bigint,                    -- Launch27 customer
  customer text,
  cancel_day date NOT NULL,              -- the day it was cancelled
  scope text NOT NULL,                   -- plan | visit
  code text NOT NULL,                    -- cancellations/reasons.js code
  details text,                          -- the note (required for "Other")
  return_date date,                      -- temporary pause: when they plan to come back
  reason_text text NOT NULL,             -- "<label>: <details>", as Launch27 keeps it
  source text NOT NULL,                  -- portal | review
  chosen_by bigint REFERENCES users(id) ON DELETE SET NULL,
  chosen_by_name text,
  reminder_sent_at timestamptz,          -- temporary pause: bell reminder sent (7 days before)
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cancellation_reasons_client_day ON cancellation_reasons (customer_id, cancel_day);
CREATE INDEX IF NOT EXISTS cancellation_reasons_booking ON cancellation_reasons (booking_id);
CREATE INDEX IF NOT EXISTS cancellation_reasons_pause ON cancellation_reasons (return_date) WHERE code = 'temporary_pause' AND reminder_sent_at IS NULL;
