-- Booking page › Changes: a tip changed in Launch27 itself (a client tipping online, or someone
-- in Launch27), as the planner's reads of Launch27 saw it: the tip on the booking before and
-- after, the read that saw it (seen_at) and the read before (prev_read_at), so the change was
-- made between the two. Who made it is not known here (docs/booking-changes.md › Tips).
-- New table only: nothing existing changes. The same file on develop, staging and main;
-- version 0075 was free on all three.
CREATE TABLE IF NOT EXISTS booking_tip_changes (
  id bigserial PRIMARY KEY,
  booking_id bigint NOT NULL,
  tip_from numeric(10, 2) NOT NULL,
  tip_to numeric(10, 2) NOT NULL,
  visit_date date,
  prev_read_at timestamptz,
  seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS booking_tip_changes_booking ON booking_tip_changes (booking_id, seen_at);
