-- Complaint tracking: delete a complaint (made by mistake, a duplicate). It leaves every list,
-- count and report, and stays in the table: whoever deleted it, a supervisor or an admin can
-- restore it for 30 days (the "Deleted" list). Nothing is erased by this.
-- The same file on develop, staging and main. On develop the columns already exist (0063 there),
-- so this changes nothing; on staging and main it adds them. Version 0071 was free on all three.
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS deleted_by bigint REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS complaint_records_deleted_idx ON complaint_records (deleted_at) WHERE deleted_at IS NOT NULL;
