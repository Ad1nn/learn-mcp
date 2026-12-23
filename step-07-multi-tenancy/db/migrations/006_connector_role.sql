-- 006: a database user for the server that can do its job and nothing more.
--
-- Until now the server signed in as the owner, who may drop tables and, on Neon, skip
-- row-level security. From here there are two roles:
-- - the owner (neondb_owner) runs these migrations and the seed script, from your computer
-- - sales_connector is the only role the Worker uses
--
-- It is created HERE, in SQL, on purpose. A role made in the Neon console joins
-- neon_superuser and gets BYPASSRLS, which skips every policy in migration 007.
--
-- No password is written here, because this file is committed. The role can't sign in until
-- npm run db:connector-password gives it one.

-- Roles belong to the whole branch, not to one database, and the test reset drops tables but
-- not roles. So create it only if it isn't there, then state its limits either way.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sales_connector') THEN
    CREATE ROLE sales_connector;
  END IF;
END
$$;
ALTER ROLE sales_connector LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- See what is in the schemas, but create nothing in them.
REVOKE CREATE ON SCHEMA public, staging FROM PUBLIC;
GRANT USAGE ON SCHEMA public, staging TO sales_connector;

-- Read the sales tables, and the old spreadsheet for compare_designs.
GRANT SELECT ON public.customers, public.categories, public.products, public.orders, public.order_items,
                staging.flat_sales TO sales_connector;

-- Write only what create_order writes. A tool that edits or deletes rows would need a new
-- migration that says so. (IDs are identity columns, which need no extra right.)
GRANT INSERT ON public.orders, public.order_items TO sales_connector;
