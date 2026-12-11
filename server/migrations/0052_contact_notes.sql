-- Pinned notes on a customer or a cleaner (replaces Kustomer's pinned notes).
--
-- contact_notes: one row per note. A note belongs to a person, named by whichever of these is
-- known: their Launch27 customer id, their Launch27 cleaner (team) id, or their support contact.
-- Reads match on any of them, so a note follows the person when a contact is linked to Launch27
-- later. Deleting is soft (deleted_at, deleted_by): nothing is lost, and an imported note someone
-- deleted is not brought back by the next import.
CREATE TABLE IF NOT EXISTS contact_notes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contact_id bigint REFERENCES contacts(id) ON DELETE SET NULL,
  l27_customer_id bigint,
  l27_team_id bigint,
  body text NOT NULL,
  pinned boolean NOT NULL DEFAULT true,
  source text NOT NULL DEFAULT 'platform',     -- platform | kustomer
  source_id text,                              -- kustomer:note:<id>; one row per Kustomer note, ever
  source_meta jsonb,                           -- kustomer: { conversation_id, customer_id }
  import_run_id bigint,                        -- the pinned-notes import that added it (for roll-back)
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  updated_by bigint REFERENCES users(id) ON DELETE SET NULL,
  deleted_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS contact_notes_source ON contact_notes (source_id) WHERE source_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS contact_notes_customer ON contact_notes (l27_customer_id) WHERE l27_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS contact_notes_team ON contact_notes (l27_team_id) WHERE l27_team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS contact_notes_contact ON contact_notes (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS contact_notes_run ON contact_notes (import_run_id) WHERE import_run_id IS NOT NULL;

-- kustomer_note_runs: each import of Kustomer's pinned notes: what it found and added, who
-- started it, and who rolled it back. Kept when the exported Kustomer data is deleted.
CREATE TABLE IF NOT EXISTS kustomer_note_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status text NOT NULL DEFAULT 'running',      -- running | completed | failed | rolled_back
  counts jsonb NOT NULL DEFAULT '{}',          -- the check's counts, plus { imported }
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  rolled_back_at timestamptz,
  rolled_back_by bigint REFERENCES users(id) ON DELETE SET NULL,
  rolled_back_notes int,
  kept_notes int,                              -- changed by someone since the import: left in place
  last_error text
);
