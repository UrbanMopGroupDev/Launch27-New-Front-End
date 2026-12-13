-- Complaint tracking, guided: what we proposed to the client, picked from the same list as the
-- final resolution so the two can be compared. The line that goes with it stays in
-- proposed_solution. Additive; empty for every existing complaint.
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS proposed_solution_category text;
