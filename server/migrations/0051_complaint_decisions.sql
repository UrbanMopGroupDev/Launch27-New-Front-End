-- Decision logging on the complaint tracker (Part B, from Nov 30 2026).
--
-- complaint_recommendations: one row each time someone logs what we did on a tracker complaint:
-- the options the playbook showed at that moment (with their rank), the one chosen, who chose,
-- who approved (with the Slack link), what it really cost, and why it happened. A complaint can
-- have several (a first answer, then a bigger one); the latest is the one that stands.
CREATE TABLE IF NOT EXISTS complaint_recommendations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id bigint NOT NULL REFERENCES complaint_records(id) ON DELETE CASCADE,
  shown jsonb NOT NULL DEFAULT '[]',      -- [{rank, response, label, kept, decided, avg_cost, grade}] as shown
  shown_basis jsonb NOT NULL DEFAULT '{}', -- {category, cause, threat, one_time, client_value}
  chosen_response text NOT NULL,          -- decisions.js DECISION_OPTIONS key
  chosen_label text NOT NULL,
  chosen_rank integer,                    -- its rank among the options shown; NULL when it was not one of them
  chosen_by bigint REFERENCES users(id) ON DELETE SET NULL,
  chosen_by_name text,
  approved_by text,
  approval_link text,                     -- the Slack message where it was approved
  real_cost numeric(10,2) NOT NULL DEFAULT 0,
  root_cause text,                        -- complaints/taxonomy.js CAUSES key
  note text,
  decided_on date NOT NULL DEFAULT current_date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS complaint_recommendations_record ON complaint_recommendations (record_id, created_at);

-- customer_credits: the ledger of credits promised to clients ($5, $10 or another amount), so a
-- credit is honoured once and only once: amount, when it expires, and when it was used.
CREATE TABLE IF NOT EXISTS customer_credits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id bigint REFERENCES complaint_records(id) ON DELETE SET NULL,
  recommendation_id bigint REFERENCES complaint_recommendations(id) ON DELETE SET NULL,
  contact_id bigint REFERENCES contacts(id) ON DELETE SET NULL,
  l27_customer_id bigint,
  customer_name text,
  amount numeric(10,2) NOT NULL CHECK (amount > 0),
  reason text,
  issued_by bigint REFERENCES users(id) ON DELETE SET NULL,
  issued_by_name text,
  issued_on date NOT NULL DEFAULT current_date,
  expires_on date,
  redeemed_on date,
  redeemed_booking_id bigint,
  redeemed_by_name text,
  voided_on date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_credits_record ON customer_credits (record_id);
CREATE INDEX IF NOT EXISTS customer_credits_open ON customer_credits (expires_on) WHERE redeemed_on IS NULL AND voided_on IS NULL;
