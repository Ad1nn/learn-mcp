-- 017: business events, saved in an outbox (src/events.ts).
--
-- An event is saved in the SAME transaction as the orders that caused it. So an order that was
-- rolled back leaves no event, and a saved order can't lose its event, whatever fails afterwards.
-- Sending happens later, from this table.
CREATE TABLE public.sales_events (
  org_id       text NOT NULL CHECK (org_id <> ''),
  -- 1, 2, 3... for each company by itself. One counter for everybody would let a company guess
  -- how busy the others are. It is safe to count like this because every writer holds the
  -- company's order-number lock (src/orders.ts), so events are also committed in this order.
  position     bigint NOT NULL CHECK (position > 0),
  event_id     uuid NOT NULL DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  -- What the event is about. The UNIQUE rule below makes it impossible to announce it twice.
  subject      text NOT NULL CHECK (subject <> ''),
  data         jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object' AND length(data::text) <= 2000),
  -- The person whose work caused it.
  caused_by    text NOT NULL CHECK (caused_by <> ''),
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- When it was handed to the queue. Empty means it still has to be.
  published_at timestamptz,
  PRIMARY KEY (org_id, position),
  UNIQUE (org_id, event_id),
  UNIQUE (org_id, name, subject)
);
COMMENT ON TABLE public.sales_events IS 'Business events of each company, waiting to be sent or already sent.';
CREATE INDEX sales_events_waiting ON public.sales_events (org_id, position) WHERE published_at IS NULL;

ALTER TABLE public.sales_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_events FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company ON public.sales_events
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON public.sales_events FROM PUBLIC, sales_connector, CURRENT_USER;

-- What happened can never be changed, only marked as published, and deleted when it is old.
GRANT SELECT, INSERT, DELETE ON public.sales_events TO sales_connector;
GRANT UPDATE (published_at) ON public.sales_events TO sales_connector;
