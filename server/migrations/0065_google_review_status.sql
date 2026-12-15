-- Google review outreach: where the team stands with each customer on asking for a Google review
-- after a happy rating ("IT WAS GREAT"). Replaces Kustomer's customer field "Google Review"
-- (googleReviewStr). Shown on the Customer 360; the Google reviews list leaves out customers who
-- have already reviewed or asked not to be contacted.
--
-- google_review_status: one row per person: their Launch27 customer id, or a support contact when
-- they are not in Launch27. Statuses (Kustomer's values in brackets):
--   emailed         couldn't reach them, sent an email asking  ("Couldnt reach but sent an email for review")
--   promised        reached them, they said they would review  ("Reached and promised to give review")
--   received        their Google review is in                  ("Received Already")
--   do_not_contact  they asked not to be contacted again       ("Client does not wish to be contacted again")
-- A status someone sets here (updated_by) is never overwritten by an import from Kustomer.
CREATE TABLE IF NOT EXISTS google_review_status (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  l27_customer_id bigint,
  contact_id bigint REFERENCES contacts(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('emailed', 'promised', 'received', 'do_not_contact')),
  note text,
  source text NOT NULL DEFAULT 'platform',     -- platform | kustomer | google (matched to a Google review)
  source_id text,                              -- kustomer:customer:<id> (the first of several, if more)
  source_meta jsonb,                           -- kustomer: { customer_ids, value, updated_at, match }
  import_run_id bigint,                        -- the Kustomer import that set it (for roll-back)
  updated_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (l27_customer_id IS NOT NULL OR contact_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS google_review_status_customer ON google_review_status (l27_customer_id) WHERE l27_customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS google_review_status_contact ON google_review_status (contact_id) WHERE l27_customer_id IS NULL AND contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS google_review_status_run ON google_review_status (import_run_id) WHERE import_run_id IS NOT NULL;

-- kustomer_review_runs: each import of Kustomer's Google review statuses: what it found and set,
-- who started it, and who rolled it back.
CREATE TABLE IF NOT EXISTS kustomer_review_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status text NOT NULL DEFAULT 'running',      -- running | completed | failed | rolled_back
  counts jsonb NOT NULL DEFAULT '{}',          -- the check's counts, plus { set }
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  rolled_back_at timestamptz,
  rolled_back_by bigint REFERENCES users(id) ON DELETE SET NULL,
  rolled_back_rows int,
  kept_rows int,                               -- changed by someone since the import: left in place
  last_error text
);
