-- 014: bulk imports that run in the background.
--
-- One row per import. How far it got is not stored here: it is counted from the orders and the
-- failures below. A counter would go wrong when a queue message arrives twice; a count can't.
CREATE TABLE public.imports (
  org_id     text NOT NULL CHECK (org_id <> ''),
  import_id  uuid NOT NULL,
  -- SHA-256 of the file's rows, so the same file sent twice isn't imported twice.
  file_hash  text NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  total_rows integer NOT NULL CHECK (total_rows > 0),
  -- refused: the person who started it lost the right to import, so the rest was not saved.
  status     text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'refused')),
  reason     text CHECK (length(reason) <= 500),
  created_by text NOT NULL CHECK (created_by <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id),
  CHECK ((status = 'refused') = (reason IS NOT NULL))
);
COMMENT ON TABLE public.imports IS 'One row per bulk import of orders from a CSV file.';
CREATE INDEX imports_by_file ON public.imports (org_id, file_hash);

-- Rows of a file that did not become an order, and why.
CREATE TABLE public.import_failures (
  org_id     text NOT NULL,
  import_id  uuid NOT NULL,
  import_row integer NOT NULL CHECK (import_row > 1),
  reason     text NOT NULL CHECK (reason <> '' AND length(reason) <= 500),
  PRIMARY KEY (org_id, import_id, import_row),
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id)
);
COMMENT ON TABLE public.import_failures IS 'Rows of an import that could not be saved, with the reason. Row 1 is the header.';

-- Which row of which import an order came from. A queue can deliver a message twice, and the
-- UNIQUE rule is the last line of defence: one row can never become two orders. Orders that
-- weren't imported have no values here, and empty values don't count as equal.
ALTER TABLE public.orders
  ADD COLUMN import_id uuid,
  ADD COLUMN import_row integer,
  ADD CONSTRAINT orders_import_both_or_none CHECK ((import_id IS NULL) = (import_row IS NULL)),
  ADD CONSTRAINT orders_one_per_import_row UNIQUE (org_id, import_id, import_row),
  ADD CONSTRAINT orders_import_fkey FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id);
COMMENT ON COLUMN public.orders.import_id IS 'The bulk import the order came from. Empty for all other orders.';
COMMENT ON COLUMN public.orders.import_row IS 'The row of the imported file, counting the header as row 1.';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.imports', 'public.import_failures'] LOOP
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

GRANT SELECT, INSERT ON public.imports, public.import_failures TO sales_connector;
GRANT UPDATE (status, reason) ON public.imports TO sales_connector;
