-- Complaint case tools on the tracker (docs/complaint-tracker.md, "Case tools"): the late-complaint
-- window, one owner per case, structured resolutions, and the booking's profit after resolution.
-- Additive only. Nothing here is written to Launch27.

-- Give up rather than wait behind the running app (a waiting deploy looks hung).
SET LOCAL lock_timeout = '15s';

ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS case_owner_user_id bigint;        -- one owner, end to end
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS complaint_received_at timestamptz; -- when the client first raised it (null = created_at)
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS service_date date;                 -- the linked Launch27 booking's day (Toronto)
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS window_na boolean NOT NULL DEFAULT false;
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS window_na_reason text;
CREATE INDEX IF NOT EXISTS complaint_records_case_owner ON complaint_records (case_owner_user_id) WHERE case_owner_user_id IS NOT NULL;

-- Complaints made here so far: the person who opened them owns them. Complaints copied from
-- Kustomer have no owner until someone takes them.
UPDATE complaint_records SET case_owner_user_id = COALESCE(case_opened_by_user_id, created_by)
 WHERE case_owner_user_id IS NULL AND source = 'ops' AND COALESCE(case_opened_by_user_id, created_by) IS NOT NULL;

-- People who worked a case before it was escalated: they keep reading and commenting.
CREATE TABLE IF NOT EXISTS complaint_case_contributors (
  record_id bigint NOT NULL REFERENCES complaint_records(id) ON DELETE CASCADE,
  user_id bigint NOT NULL,
  reason text,
  added_by bigint,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, user_id)
);

-- The case timeline: every status, owner, resolution, approval and override change. Rows are only
-- ever added; the rule below turns any UPDATE into nothing.
CREATE TABLE IF NOT EXISTS complaint_case_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id bigint NOT NULL REFERENCES complaint_records(id) ON DELETE CASCADE,
  actor_id bigint,
  actor_name text,
  kind text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS complaint_case_events_record ON complaint_case_events (record_id, at, id);
CREATE OR REPLACE RULE complaint_case_events_no_update AS ON UPDATE TO complaint_case_events DO INSTEAD NOTHING;

-- What we offered the client, one row per resolution (a case can have several).
CREATE TABLE IF NOT EXISTS complaint_case_resolutions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id bigint NOT NULL REFERENCES complaint_records(id) ON DELETE CASCADE,
  type text NOT NULL,                   -- apology | credit | comp_hours | reclean | partial_refund | full_refund
  status text NOT NULL DEFAULT 'offered', -- offered | accepted | declined | fulfilled
  amount numeric(10,2),                 -- credit, refund
  pct numeric(6,2),                     -- partial refund, % of the booking subtotal
  hours numeric(6,2),                   -- comp hours, reclean
  cleaner_id bigint,                    -- reclean cleaner, or who did the comp hours
  cleaner_name text,
  booking_subtotal numeric(10,2),       -- the booking's subtotal when it was offered
  cost numeric(10,2),                   -- what it costs us, worked out at each change (null = inputs missing)
  cost_missing text,
  outside_window boolean NOT NULL DEFAULT false,
  justification text,
  approval text,                        -- null (not needed) | pending | approved | rejected
  approved_by bigint,
  approved_at timestamptz,
  approval_note text,
  created_by bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS complaint_case_resolutions_record ON complaint_case_resolutions (record_id);

-- Case settings (admins): window, credit tiers, stale days, thresholds, wages, margins, roles.
CREATE TABLE IF NOT EXISTS complaint_case_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  data jsonb NOT NULL DEFAULT '{}',
  updated_by bigint,
  updated_at timestamptz NOT NULL DEFAULT now()
);
