-- The cutover from Kustomer (docs/kustomer-migration.md, "The cutover").
--
-- 1. A later import adds messages and notes to conversations imported before: how many it touched.
ALTER TABLE kustomer_import_runs ADD COLUMN IF NOT EXISTS updated int NOT NULL DEFAULT 0;

-- 2. Who Kustomer's user ids and queue ids are, read from Kustomer when the cutover is checked,
--    and the person or queue here that a lead picked for one by hand (portal_id; it wins over the
--    match by email or name).
CREATE TABLE IF NOT EXISTS kustomer_directory (
  kind text NOT NULL,                             -- user | queue
  kustomer_id text NOT NULL,
  name text,
  email text,
  portal_id bigint,                               -- users.id or queues.id picked by hand
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, kustomer_id)
);

-- 3. Each cutover: every open conversation from before the cutoff marked done, except the ones
--    still open in Kustomer, which are opened in Kustomer's queue with Kustomer's owner.
CREATE TABLE IF NOT EXISTS kustomer_cutover_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status text NOT NULL DEFAULT 'applied',         -- applied | undone
  cutoff_at timestamptz NOT NULL,                 -- conversations whose last message is before this
  applied_at timestamptz NOT NULL,                -- stamped on every conversation it changed
  counts jsonb NOT NULL DEFAULT '{}',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  undone_by bigint REFERENCES users(id),
  undone jsonb
);

-- What each conversation was before, so a cutover can be undone.
CREATE TABLE IF NOT EXISTS kustomer_cutover_changes (
  run_id bigint NOT NULL REFERENCES kustomer_cutover_runs(id) ON DELETE CASCADE,
  conversation_id bigint NOT NULL,
  action text NOT NULL,                           -- closed | opened | thread (its email thread was handed to the opened conversation)
  before jsonb NOT NULL,
  PRIMARY KEY (run_id, conversation_id, action)
);
