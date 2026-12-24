-- 009: which tier each company is on, and which database holds its data (book lesson 19.7).
--
-- Only the SHARED database's copy of this table is ever read. The same migrations run on every
-- tenant database, so a dedicated one has the table too, and it stays empty there.
--
-- A company with no row is on the shared tier. database_binding is the name of a Hyperdrive
-- binding in wrangler.jsonc, never an address: no password belongs in a table.
CREATE TABLE public.tenants (
  org_id           text PRIMARY KEY CHECK (org_id <> ''),
  tier             text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  database_binding text NOT NULL,
  -- The shared tier means the shared database, and an enterprise company is never in it.
  CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);
COMMENT ON TABLE public.tenants IS 'The tier of each company and the database that holds its data. No row means the shared tier.';

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company ON public.tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON public.tenants FROM PUBLIC, sales_connector, CURRENT_USER;

-- The server may look, but not change: a bug in a tool must not be able to move a company.
-- The owner changes tiers with npm run tenant:enterprise.
GRANT SELECT ON public.tenants TO sales_connector;
