-- 010: each company's own settings (book lesson 19.11). One row per company, in the same
-- database as its orders. A company with no row has the defaults in src/settings.ts.
CREATE TABLE public.company_settings (
  org_id                  text PRIMARY KEY CHECK (org_id <> ''),
  -- A label for amounts, as an ISO 4217 code. Changing it converts nothing.
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- An order of this amount or more counts as a large one. Empty means the company set none.
  sales_threshold         numeric(12, 2) CHECK (sales_threshold > 0),
  updated_by              text NOT NULL CHECK (updated_by <> ''),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.company_settings IS 'One row of settings per company.';

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company ON public.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, sales_connector, CURRENT_USER;

-- Postgres knows the company but not the person's role, so "admins only" is checked in the tool.
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO sales_connector;
