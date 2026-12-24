-- My email signature: anyone can write their own in place of the team signature, for their emails
-- only. A signature saved from now on while the team signature is on is marked as replacing it.
-- Signatures saved earlier stay as they were: kept, and not used while the team signature is on.
ALTER TABLE user_signatures ADD COLUMN IF NOT EXISTS replaces_team boolean NOT NULL DEFAULT false;
