-- 005: explain the design inside the database itself.
--
-- Postgres can store a comment on any table or column. describe_schema returns these with
-- the columns and keys, so the explanation the model reads always travels with the schema.

COMMENT ON TABLE public.customers IS 'The businesses that buy from the company. One row per customer, so each has one city.';
COMMENT ON TABLE public.categories IS 'Product groups, such as Rice or Spices.';
COMMENT ON TABLE public.products IS 'The catalog. A product can be here before anyone has bought it.';
COMMENT ON TABLE public.orders IS 'One row per order: who placed it and when.';
COMMENT ON TABLE public.order_items IS 'One row per product on an order. Links orders to products (many-to-many).';

COMMENT ON COLUMN public.products.list_price IS 'Today''s catalog price in PKR. It changes over time.';
COMMENT ON COLUMN public.order_items.unit_price IS 'The price in PKR on the day of the sale. A copy on purpose: changing list_price must not change past revenue.';
