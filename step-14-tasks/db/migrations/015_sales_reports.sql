-- 015: yearly sales reports, built by a Cloudflare Workflow (src/report-workflow.ts).
--
-- One row per run. Cloudflare forgets a finished run after 3 days on the free plan, so what
-- people may ask about later is kept here.
CREATE TABLE public.sales_reports (
  org_id        text NOT NULL CHECK (org_id <> ''),
  -- Also the ID of the Workflow instance that builds it.
  run_id        uuid NOT NULL,
  year          integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  currency      text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status        text NOT NULL DEFAULT 'running'
                CHECK (status IN ('running', 'waiting_for_approval', 'published', 'refused', 'expired', 'failed')),
  -- What the run is doing now, or was doing when it ended.
  step          text NOT NULL DEFAULT 'Starting' CHECK (length(step) <= 100),
  reason        text CHECK (length(reason) <= 500),
  -- Orders after this one were added while the report was being built, and don't count.
  last_order_id integer,
  report        jsonb,
  started_by    text NOT NULL CHECK (started_by <> ''),
  approved_by   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz,
  PRIMARY KEY (org_id, run_id),
  CHECK ((status IN ('refused', 'expired', 'failed')) = (reason IS NOT NULL)),
  CHECK (status NOT IN ('waiting_for_approval', 'published') OR report IS NOT NULL),
  CHECK ((status = 'published') = (published_at IS NOT NULL AND approved_by IS NOT NULL))
);
COMMENT ON TABLE public.sales_reports IS 'One row per yearly sales report, with its progress and, once built, its numbers.';
-- The last line of defence against two runs of the same report at once.
CREATE UNIQUE INDEX sales_reports_one_active ON public.sales_reports (org_id, started_by, year)
  WHERE status IN ('running', 'waiting_for_approval');

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company ON public.sales_reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON public.sales_reports FROM PUBLIC, sales_connector, CURRENT_USER;

-- Whose report it is, and for which year, can never change.
GRANT SELECT, INSERT ON public.sales_reports TO sales_connector;
GRANT UPDATE (status, step, reason, last_order_id, report, approved_by, published_at) ON public.sales_reports TO sales_connector;
