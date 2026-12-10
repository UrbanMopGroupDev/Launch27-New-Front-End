-- Check-in and late-arrival alerts (docs/late-alerts.md).
--
-- late_alerts: one row per visit, cleaner and stage for a day: "not on the way" (no_enroute) when
-- the arrival window started, "not checked in" (no_checkin) when it ended. It records when the
-- flag was first seen, when it cleared (the cleaner checked in), whether Slack was told (once),
-- and who marked it as handled. Nothing here is sent to Launch27.
CREATE TABLE IF NOT EXISTS late_alerts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  day date NOT NULL,
  booking_id bigint NOT NULL,
  cleaner_id bigint NOT NULL,
  kind text NOT NULL,                 -- no_enroute | no_checkin
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  cleared_at timestamptz,
  slack_posted_at timestamptz,
  handled_by bigint REFERENCES users(id) ON DELETE SET NULL,
  handled_at timestamptz,
  UNIQUE (day, booking_id, cleaner_id, kind)
);
CREATE INDEX IF NOT EXISTS late_alerts_day ON late_alerts (day) WHERE cleared_at IS NULL;
