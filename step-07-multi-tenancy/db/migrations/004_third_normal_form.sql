-- 004: THIRD NORMAL FORM. No column depends on another column that isn't the key.
--
-- Columns that break it in staging.orders_2nf: customer_name and customer_city. They
-- describe the customer (customer_email), and only reach the order through the customer.
-- That is why Karachi Foods could have two cities.
--
-- The fix: a customers table, with each order pointing at its customer. Categories get a
-- table too. products_2nf doesn't strictly break 3NF, but a category is a thing of its
-- own: with one row each, renaming it is one change, and "Dals" can't appear by a typo.
--
-- These are the real tables, so they live in public and carry every rule we can state:
-- - The company is part of EVERY key. A foreign key includes org_id, so an order can only
--   point at a customer of the same company: Postgres refuses anything else.
-- - NOT NULL, CHECK and UNIQUE refuse bad data, whoever writes it.

CREATE TABLE public.customers (
  org_id      text    NOT NULL,
  customer_id integer GENERATED ALWAYS AS IDENTITY,
  name        text    NOT NULL CHECK (name <> ''),
  email       text    NOT NULL CHECK (email LIKE '%_@_%'),
  city        text    NOT NULL CHECK (city <> ''),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
  org_id      text    NOT NULL,
  category_id integer GENERATED ALWAYS AS IDENTITY,
  name        text    NOT NULL CHECK (name <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE public.products (
  org_id      text    NOT NULL,
  product_id  integer GENERATED ALWAYS AS IDENTITY,
  category_id integer NOT NULL,
  name        text    NOT NULL CHECK (name <> ''),
  -- Today's catalog price, in Pakistani rupees. It changes over time.
  list_price  numeric(12, 2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
  org_id       text    NOT NULL,
  order_id     integer GENERATED ALWAYS AS IDENTITY,
  customer_id  integer NOT NULL,
  order_number text    NOT NULL CHECK (order_number <> ''),
  order_date   date    NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_number),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id     text    NOT NULL,
  order_id   integer NOT NULL,
  product_id integer NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  -- A COPY ON PURPOSE. It looks like products.list_price, but it is a different fact: what
  -- the customer paid that day. If we looked the price up in products instead, raising a
  -- price today would change last year's revenue.
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  -- One line per product on an order.
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

-- Postgres indexes primary and unique keys by itself, but not foreign keys. These cover
-- the lookups the tools make: a customer's orders, orders by date, a product's sales.
CREATE INDEX orders_by_customer ON public.orders (org_id, customer_id);
CREATE INDEX orders_by_date ON public.orders (org_id, order_date);
CREATE INDEX order_items_by_product ON public.order_items (org_id, product_id);

-- Move the data, parents before children, so every foreign key has something to point at.

-- One row per customer. Where the spreadsheet disagrees, the most recent order wins, so
-- Karachi Foods is in Hyderabad.
INSERT INTO public.customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email) org_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_email, order_date DESC, order_number DESC;

INSERT INTO public.categories (org_id, name)
SELECT DISTINCT org_id, category FROM staging.products_2nf ORDER BY org_id, category;

INSERT INTO public.products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product, p.list_price
FROM staging.products_2nf AS p
JOIN public.categories AS c ON c.org_id = p.org_id AND c.name = p.category
ORDER BY p.org_id, p.product;

INSERT INTO public.orders (org_id, customer_id, order_number, order_date)
SELECT o.org_id, c.customer_id, o.order_number, o.order_date
FROM staging.orders_2nf AS o
JOIN public.customers AS c ON c.org_id = o.org_id AND c.email = o.customer_email
ORDER BY o.org_id, o.order_date, o.order_number;

INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT i.org_id, o.order_id, p.product_id, i.quantity, i.unit_price
FROM staging.order_items_2nf AS i
JOIN public.orders AS o ON o.org_id = i.org_id AND o.order_number = i.order_number
JOIN public.products AS p ON p.org_id = i.org_id AND p.name = i.product;
