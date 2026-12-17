-- A complaint can be about more than one cleaner (two cleaners sent to the same clean).
-- `cleaners` holds them all as [{ "id": <Launch27 team id or null>, "name": "…" }, …] when they
-- were picked as a list. cleaner_name stays every name joined with ", " (the list, search and
-- sort read it) and cleaner_id stays the first linked cleaner. An empty list means the complaint
-- has just the one cleaner in cleaner_id / cleaner_name, as every complaint did before.
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS cleaners jsonb NOT NULL DEFAULT '[]'::jsonb;
