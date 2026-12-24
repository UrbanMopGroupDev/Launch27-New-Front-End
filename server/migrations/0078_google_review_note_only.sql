-- Google reviews: a note on someone who has no status yet ("Not asked yet"), so the team can
-- write what happened on a call (e.g. "No answer, try Friday") before there is an outcome.
-- google_review_status.status may now be empty: a row with a note and no status is a note only,
-- and that person is still on To ask. A row always has a status or a note (the server removes
-- it when both are gone).
-- Additive only: one column allowed to be empty. The earlier release never writes an empty
-- status and reads one as "Not asked yet". Numbered 0078: production has 0077_own_signature. On the
-- dev database it first ran as 0077_google_review_note_only (same statement); its record there
-- moves to this file (REPLACED in server/src/db/migrate.js, on develop).
ALTER TABLE google_review_status ALTER COLUMN status DROP NOT NULL;
