-- KPI scorecard: "As reported" snapshots (docs/kpi.md, "As reported").
-- 1. kpi_month_figures.rules_version: the churn rule set a dated copy was worked out under.
--    NULL = a copy made before this column existed ("old rules" on the page); 1 = those same old
--    rules, written once as the baseline just before the rules changed; 2 = moved to Commercial is
--    not churn, switched to one-time is its own loss. Older code that inserts without the column
--    keeps working (it writes NULL).
-- 2. kpi_reported_marks: an admin marks the figures as they stood on a date as the ones reported
--    (e.g. "November month-end report"). A label on a date, nothing else: the figures themselves
--    stay in kpi_month_figures and are never changed.
-- Additive only: one nullable column, one new table. Version 0076 was free on develop, staging and main.
ALTER TABLE kpi_month_figures ADD COLUMN IF NOT EXISTS rules_version integer;
CREATE TABLE IF NOT EXISTS kpi_reported_marks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand text NOT NULL,
  month text NOT NULL,                 -- YYYY-MM: the month whose figures were reported
  as_of date NOT NULL,                 -- the figures as they stood at the end of this day (Toronto)
  label text NOT NULL,
  marked_by bigint REFERENCES users(id) ON DELETE SET NULL,
  marked_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand, month, as_of)
);
