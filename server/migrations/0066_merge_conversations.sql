-- Merge tickets: several conversations with the same person become one. The messages, notes and
-- calls of the merged conversations move into the one that is kept; a merged conversation stays
-- as a closed, empty record that points at the one it went into (merged_into_id), so anything
-- that refers to it (a complaint, a notification, an old link, an email thread) still finds the
-- conversation. Merged conversations are left out of the inbox lists.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS merged_into_id bigint REFERENCES conversations(id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS merged_at timestamptz;
CREATE INDEX IF NOT EXISTS conversations_merged_into ON conversations (merged_into_id) WHERE merged_into_id IS NOT NULL;
