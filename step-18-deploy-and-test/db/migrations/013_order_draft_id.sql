-- 013: remember which draft an order came from.
--
-- submit_draft saves the order here and then empties the draft in the user's Durable Object.
-- Those are two separate systems, so the second part can fail after the first has worked. The
-- rep then submits again, and without this column that would record the order twice. With it,
-- the server finds the order this draft already became (src/orders.ts).
ALTER TABLE public.orders ADD COLUMN draft_id uuid;
COMMENT ON COLUMN public.orders.draft_id IS 'ID of the draft the order was submitted from. Empty for orders recorded without a draft.';

-- The last line of defence: even a bug can't save one draft as two orders. Empty values don't
-- count as equal, so orders without a draft are not limited.
ALTER TABLE public.orders ADD CONSTRAINT orders_one_per_draft UNIQUE (org_id, draft_id);
