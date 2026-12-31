-- 002: FIRST NORMAL FORM. Every cell holds one value, and there are no lists in a cell.
--
-- Columns that break it in staging.flat_sales: product, category, unit_price and quantity.
-- Four rows hold lists such as 'Black Tea 950g; White Sugar 5kg' with quantity '3; 4'.
--
-- The fix: one row per product per order. unnest() with several arrays walks them side by
-- side, so the 1st product gets the 1st price and the 1st quantity, and so on. A cell with
-- one value is just a list of one, so every row goes through the same query.
-- Each value also gets its real type here, so a bad date or number fails the migration
-- now instead of a report later.

CREATE TABLE staging.sales_1nf (
  org_id         text NOT NULL,
  order_number   text NOT NULL,
  product        text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  category       text NOT NULL,
  unit_price     numeric(12, 2) NOT NULL,
  quantity       integer NOT NULL,
  -- What identifies a row now: this product, on this order, in this company.
  PRIMARY KEY (org_id, order_number, product)
);

INSERT INTO staging.sales_1nf
  (org_id, order_number, product, order_date, customer_name, customer_email, customer_city, category, unit_price, quantity)
SELECT f.org_id, f.order_number, item.product, f.order_date::date,
       f.customer_name, f.customer_email, f.customer_city,
       item.category, item.unit_price::numeric(12, 2), item.quantity::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product, '; '),
  string_to_array(f.category, '; '),
  string_to_array(f.unit_price, '; '),
  string_to_array(f.quantity, '; ')
) AS item (product, category, unit_price, quantity);
