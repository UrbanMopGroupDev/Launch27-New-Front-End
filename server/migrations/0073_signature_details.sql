-- The team email signature (Support settings -> My email signature): one signature everyone's
-- emails end with, written by an admin, filled in with each person's own details. These are the
-- two each person adds themselves; their name and email come from their login.
ALTER TABLE users ADD COLUMN IF NOT EXISTS job_title text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS direct_phone text;
