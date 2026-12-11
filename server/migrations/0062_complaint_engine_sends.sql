-- Complaint engine (demo, dev and QA): one row each time someone sends one of the engine's
-- prewritten emails from a tracker complaint: the options shown at that moment, the one sent,
-- the email as it went out, and who sent it. A complaint can have several (an apology, then a
-- re-clean offer); the latest is shown on the card.
CREATE TABLE IF NOT EXISTS complaint_engine_sends (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id bigint NOT NULL REFERENCES complaint_records(id) ON DELETE CASCADE,
  scenario text NOT NULL,                 -- engine.js SCENARIOS key
  shown jsonb NOT NULL DEFAULT '[]',      -- [{key, label, state, kept, of, avg_cost, confidence}] as shown
  option_key text NOT NULL,               -- decisions.js DECISION_OPTIONS key
  option_label text NOT NULL,
  option_state text NOT NULL,             -- recommended | alternative | not_recommended
  subject text NOT NULL,
  body text NOT NULL,
  edited boolean NOT NULL DEFAULT false,  -- the agent changed the prewritten wording
  conversation_id bigint REFERENCES conversations(id) ON DELETE SET NULL,
  message_id bigint REFERENCES messages(id) ON DELETE SET NULL,
  delivery_state text,                    -- sandbox | sent | failed | not_connected
  status_set text,                        -- the complaint status this send moved it to
  sent_by bigint REFERENCES users(id) ON DELETE SET NULL,
  sent_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS complaint_engine_sends_record ON complaint_engine_sends (record_id, created_at);
