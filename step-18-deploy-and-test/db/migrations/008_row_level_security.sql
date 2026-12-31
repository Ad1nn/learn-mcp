-- 008: Postgres itself keeps the companies apart (book lessons 19.8 to 19.10).
--
-- Every table with an org_id gets the same policy. It compares each row's company with a
-- setting that src/db.ts makes at the start of each transaction:
-- - USING decides which rows a query may see.
-- - WITH CHECK decides which rows it may write.
-- When no company is set, current_setting(..., true) gives NULL (or '' on a connection that
-- was used before). Neither equals any org_id, so a query that forgot to set the company
-- sees nothing at all: it fails closed.
--
-- The policy is for ALL roles, not only sales_connector. FORCE applies it to the table's
-- owner too. On Neon the owner still skips it, because neondb_owner has BYPASSRLS, and that
-- right beats FORCE. So FORCE is a second lock for the day the owner loses that right, and
-- the real protection is that the Worker signs in as a role without it.
--
-- TRUNCATE empties a table without looking at policies, so nobody gets to use it.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY own_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, sales_connector, CURRENT_USER', t);
  END LOOP;
END
$$;
