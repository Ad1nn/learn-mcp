-- 007: remember who recorded an order.
--
-- The user's ID comes from the verified token, never from the model. Orders imported from
-- the spreadsheet have no value here, because nobody recorded who typed them.
ALTER TABLE public.orders ADD COLUMN created_by text CHECK (created_by <> '');
COMMENT ON COLUMN public.orders.created_by IS 'ID of the signed-in user who recorded the order. Empty for orders imported from the old spreadsheet.';
