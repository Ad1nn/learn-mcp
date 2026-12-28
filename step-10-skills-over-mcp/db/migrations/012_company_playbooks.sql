-- 012: each company's playbook: its sales target, product terms and sign-off steps. The server
-- turns one row into that company's company-playbook skill (src/skills.ts). One row per company,
-- in the same database as its orders. No row means the company has no playbook.
--
-- The tool checks each text's length. The limits here are a second, rougher check, so a bug in
-- the tool can't store something huge.
CREATE TABLE public.company_playbooks (
  org_id               text PRIMARY KEY CHECK (org_id <> ''),
  -- In the company's own currency (company_settings). Empty means no target is set.
  monthly_sales_target numeric(12, 2) CHECK (monthly_sales_target > 0),
  -- [{"product": "...", "terms": "..."}]
  product_terms        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(product_terms) = 'array' AND length(product_terms::text) <= 60000),
  -- ["first step", "second step"]
  sign_off_steps       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sign_off_steps) = 'array' AND length(sign_off_steps::text) <= 30000),
  updated_by           text NOT NULL CHECK (updated_by <> ''),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.company_playbooks IS 'One playbook per company: its sales target, product terms and sign-off steps.';

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company ON public.company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON public.company_playbooks FROM PUBLIC, sales_connector, CURRENT_USER;

-- Postgres knows the company but not the person's role, so "admins only" is checked in the tool.
GRANT SELECT, INSERT, UPDATE ON public.company_playbooks TO sales_connector;
