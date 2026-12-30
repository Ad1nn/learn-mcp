-- 003: SECOND NORMAL FORM. Every column depends on the WHOLE key, not on part of it.
--
-- The key of staging.sales_1nf is (org_id, order_number, product). Columns that break 2NF:
-- - order_date, customer_name, customer_email, customer_city depend on order_number alone.
-- - category depends on product alone.
-- quantity depends on both (how many of THIS product on THIS order), and so does
-- unit_price: it is what this product cost on this order, not what it costs today.
--
-- The fix: a table for facts about an order, one for facts about a product, and what is
-- left stays with the order line.

-- Now that a product gets one row, its two spellings must become one.
UPDATE staging.sales_1nf SET product = 'Sunflower Oil 1L' WHERE product = 'Sunflower oil 1 L';

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_number   text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

-- If two lines of one order disagreed about its date or customer, DISTINCT would give two
-- rows for that order, and the primary key would stop the migration.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_number, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

CREATE TABLE staging.products_2nf (
  org_id     text NOT NULL,
  product    text NOT NULL,
  category   text NOT NULL,
  list_price numeric(12, 2) NOT NULL,
  PRIMARY KEY (org_id, product)
);

-- The spreadsheet disagrees with itself, so we choose a rule and write it down:
-- - category: the one used on most rows wins ("Pulses" beats "Dals" for Moong Dal 1kg).
-- - list_price: the price on the product's most recent order is today's catalog price.
INSERT INTO staging.products_2nf (org_id, product, category, list_price)
SELECT org_id, product,
       mode() WITHIN GROUP (ORDER BY category),
       (array_agg(unit_price ORDER BY order_date DESC, order_number DESC))[1]
FROM staging.sales_1nf
GROUP BY org_id, product;

CREATE TABLE staging.order_items_2nf (
  org_id       text NOT NULL,
  order_number text NOT NULL,
  product      text NOT NULL,
  quantity     integer NOT NULL,
  unit_price   numeric(12, 2) NOT NULL,
  PRIMARY KEY (org_id, order_number, product)
);

INSERT INTO staging.order_items_2nf
SELECT org_id, order_number, product, quantity, unit_price
FROM staging.sales_1nf;
