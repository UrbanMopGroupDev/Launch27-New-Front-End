-- KPI scorecard: a dated copy of each month's figures (docs/kpi.md, "Snapshots").
-- A row is added only when a month's figure changes (value, numerator or denominator), so the
-- history shows how a month has moved: churn stays provisional for 90 days after the month ends.
-- Derived from the read-only sources; nothing here is written back anywhere.
CREATE TABLE IF NOT EXISTS kpi_month_figures (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  brand text NOT NULL,
  kpi text NOT NULL,                   -- churn | churn_service | ... | reactivations
  month text NOT NULL,                 -- YYYY-MM
  model text NOT NULL,                 -- churn rules the figure was calculated under: current | new
  value numeric,
  num numeric,
  den numeric,
  calculated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kpi_month_figures_lookup ON kpi_month_figures (brand, model, kpi, month, calculated_at DESC);
