-- Saved replies get a folder (the Kustomer folder they came from, or one picked here) and remember
-- where they came from: source 'kustomer' with Kustomer's shortcut id, so importing again updates
-- the same reply instead of adding a second. edited_at is set when someone saves the reply here;
-- an import never overwrites a reply edited here.
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS folder text;
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'portal';
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS kustomer_id text;
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS imported_at timestamptz;
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS edited_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS canned_responses_kustomer ON canned_responses (kustomer_id) WHERE kustomer_id IS NOT NULL;
