-- Complaint Case v2 (docs/complaint-case.md): the tracker's complaint becomes a case that says
-- where it stands, what is missing and what the fix costs. Additive: every column is empty for
-- the complaints already there, and the code in production today never reads them.

ALTER TABLE complaint_records
  ADD COLUMN IF NOT EXISTS damage_flag boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS damage_estimate numeric(10,2),
  ADD COLUMN IF NOT EXISTS close_reason text,                    -- e.g. "Auto-closed: no response"
  ADD COLUMN IF NOT EXISTS cleaner_feedback_pending_on date,     -- "Pending: requested from cleaner on ..."
  ADD COLUMN IF NOT EXISTS awaiting_since timestamptz,           -- when it last became Awaiting client response
  ADD COLUMN IF NOT EXISTS closing_notice_at timestamptz,        -- when the closing notice went out
  ADD COLUMN IF NOT EXISTS case_money jsonb,                     -- the booking's figures when it was linked: revenue, labour, wage, LTV
  ADD COLUMN IF NOT EXISTS case_resolution jsonb,                -- the fix picked: kind, what the client sees, what it costs us
  ADD COLUMN IF NOT EXISTS escalation jsonb;                     -- sent to the office manager: why, by whom, the answer

-- Every status change, with who and when. The SLA clock reads its pauses from here.
CREATE TABLE IF NOT EXISTS complaint_status_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id bigint NOT NULL REFERENCES complaint_records(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  by_user bigint REFERENCES users(id) ON DELETE SET NULL,
  by_name text,                          -- "Auto-close" for the daily job, "Client replied" for a reply
  note text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS complaint_status_log_record ON complaint_status_log (record_id, at, id);

-- "This looks like a client complaint": one row per conversation an inbound message flagged.
-- open: nobody has answered the banner; logged: a case was made; dismissed: "Not a complaint",
-- with the reason, kept so the rules can be tuned.
CREATE TABLE IF NOT EXISTS complaint_flags (
  conversation_id bigint PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  message_id bigint REFERENCES messages(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'open',    -- open | logged | dismissed
  signals jsonb NOT NULL DEFAULT '{}',   -- { category, tone, words: [...], by: rules | model }
  flagged_at timestamptz NOT NULL DEFAULT now(),
  record_id bigint REFERENCES complaint_records(id) ON DELETE SET NULL,
  answered_by bigint REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  dismiss_reason text,
  dismiss_note text
);
CREATE INDEX IF NOT EXISTS complaint_flags_open ON complaint_flags (flagged_at) WHERE state = 'open';

-- How far the complaint check has read the inbox (one row).
CREATE TABLE IF NOT EXISTS complaint_scan_state (
  id integer PRIMARY KEY CHECK (id = 1),
  last_message_id bigint NOT NULL DEFAULT 0,
  last_daily_run date
);

-- A case's photos. From the thread: a reference to the message's file (nothing is copied).
-- Dropped in by hand (the fallback): the image itself.
CREATE TABLE IF NOT EXISTS complaint_photos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id bigint NOT NULL REFERENCES complaint_records(id) ON DELETE CASCADE,
  source text NOT NULL,                  -- email | sms | note | upload
  message_id bigint REFERENCES messages(id) ON DELETE CASCADE,
  idx integer,                           -- which file of that message
  note_image_id bigint,                  -- source = note
  filename text,
  content_type text,
  size integer,
  data bytea,                            -- source = upload only
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS complaint_photos_ref ON complaint_photos (record_id, source, message_id, idx) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS complaint_photos_record ON complaint_photos (record_id, id);

-- The credit ledger: what the credit costs us, the visit it was given for, and complimentary hours.
ALTER TABLE customer_credits
  ADD COLUMN IF NOT EXISTS our_cost numeric(10,2),
  ADD COLUMN IF NOT EXISTS source_booking_id bigint,
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'credit',  -- credit | comp_hours
  ADD COLUMN IF NOT EXISTS hours numeric(6,2);
CREATE INDEX IF NOT EXISTS customer_credits_customer ON customer_credits (l27_customer_id) WHERE l27_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_credits_contact ON customer_credits (contact_id) WHERE contact_id IS NOT NULL;
