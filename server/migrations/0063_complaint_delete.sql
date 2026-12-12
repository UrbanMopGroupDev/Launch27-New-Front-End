-- Complaint tracking: a complaint made by mistake can be deleted. It leaves every list, count and
-- report, and stays in the table: whoever deleted it, or a lead, can restore it for 30 days
-- (the "Deleted" list). Nothing is erased by this.
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE complaint_records ADD COLUMN IF NOT EXISTS deleted_by bigint REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS complaint_records_deleted_idx ON complaint_records (deleted_at) WHERE deleted_at IS NOT NULL;
