-- 016: sales reports as MCP tasks (src/report-tasks.ts).
--
-- 1. A report covers whole months, from first_month to last_month, instead of one calendar year.
-- 2. Two new states: waiting for the person's answer about a big report, and cancelled.
-- 3. How far the run is, and when it last moved, for the task's status.
ALTER TABLE public.sales_reports
  -- Both are the first day of their month. last_month is included in the report.
  ADD COLUMN first_month date,
  ADD COLUMN last_month  date,
  -- Orders the report covers, counted by the first step.
  ADD COLUMN order_count integer CHECK (order_count >= 0),
  ADD COLUMN steps_done  integer NOT NULL DEFAULT 0 CHECK (steps_done >= 0),
  ADD COLUMN steps_total integer CHECK (steps_total > 0),
  ADD COLUMN updated_at  timestamptz NOT NULL DEFAULT now();

UPDATE public.sales_reports SET first_month = make_date(year, 1, 1), last_month = make_date(year, 12, 1);

ALTER TABLE public.sales_reports
  ALTER COLUMN first_month SET NOT NULL,
  ALTER COLUMN last_month  SET NOT NULL,
  ADD CONSTRAINT sales_reports_whole_months CHECK (
    first_month = date_trunc('month', first_month)::date AND last_month = date_trunc('month', last_month)::date AND first_month <= last_month),
  -- These two list the states, so they are replaced.
  DROP CONSTRAINT sales_reports_status_check,
  ADD CONSTRAINT sales_reports_status_check CHECK (status IN
    ('running', 'waiting_for_confirmation', 'waiting_for_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

-- "Every report that ended without being published says why", now with cancelled. The old rule
-- has a name Postgres made up, so it is found by its text.
DO $$
DECLARE old_rule text;
BEGIN
  SELECT conname INTO STRICT old_rule FROM pg_constraint
  WHERE conrelid = 'public.sales_reports'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%reason IS NOT NULL%';
  EXECUTE format('ALTER TABLE public.sales_reports DROP CONSTRAINT %I', old_rule);
END $$;
ALTER TABLE public.sales_reports ADD CONSTRAINT sales_reports_reason_when_ended
  CHECK ((status IN ('refused', 'expired', 'failed', 'cancelled')) = (reason IS NOT NULL));

-- Still at most one active report per person and period.
DROP INDEX public.sales_reports_one_active;
CREATE UNIQUE INDEX sales_reports_one_active ON public.sales_reports (org_id, started_by, first_month, last_month)
  WHERE status IN ('running', 'waiting_for_confirmation', 'waiting_for_approval');

ALTER TABLE public.sales_reports DROP COLUMN year;

-- Whose report it is, and for which months, can still never change.
GRANT UPDATE (order_count, steps_done, steps_total, updated_at) ON public.sales_reports TO sales_connector;
