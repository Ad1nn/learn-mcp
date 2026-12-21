// The SQL that copies the demo company's sales into another company. Used by
// seed-my-company.ts and by the tests, so the tests check the same copy you run.

export const DEMO_COMPANY = "demo-company";

// Parents before children. IDs are generated, so the copies get new ones, and each child
// finds its new parent by the name, email or order number that identifies it for people.
// $1 is your company and $2 is the demo company.
export const COPIES: [table: string, sql: string][] = [
  [
    "staging.flat_sales",
    `INSERT INTO staging.flat_sales (org_id, order_number, order_date, customer_name, customer_email,
                                     customer_city, product, category, unit_price, quantity)
     SELECT $1, order_number, order_date, customer_name, customer_email,
            customer_city, product, category, unit_price, quantity
     FROM staging.flat_sales WHERE org_id = $2 ORDER BY line_id`,
  ],
  [
    "customers",
    `INSERT INTO customers (org_id, name, email, city)
     SELECT $1, name, email, city FROM customers WHERE org_id = $2 ORDER BY customer_id`,
  ],
  [
    "categories",
    `INSERT INTO categories (org_id, name)
     SELECT $1, name FROM categories WHERE org_id = $2 ORDER BY category_id`,
  ],
  [
    "products",
    `INSERT INTO products (org_id, category_id, name, list_price)
     SELECT $1, mine.category_id, p.name, p.list_price
     FROM products p
     JOIN categories demo ON demo.org_id = p.org_id AND demo.category_id = p.category_id
     JOIN categories mine ON mine.org_id = $1 AND mine.name = demo.name
     WHERE p.org_id = $2 ORDER BY p.product_id`,
  ],
  [
    "orders",
    `INSERT INTO orders (org_id, customer_id, order_number, order_date)
     SELECT $1, mine.customer_id, o.order_number, o.order_date
     FROM orders o
     JOIN customers demo ON demo.org_id = o.org_id AND demo.customer_id = o.customer_id
     JOIN customers mine ON mine.org_id = $1 AND mine.email = demo.email
     WHERE o.org_id = $2 ORDER BY o.order_id`,
  ],
  [
    "order_items",
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, my_order.order_id, my_product.product_id, i.quantity, i.unit_price
     FROM order_items i
     JOIN orders demo_order ON demo_order.org_id = i.org_id AND demo_order.order_id = i.order_id
     JOIN orders my_order ON my_order.org_id = $1 AND my_order.order_number = demo_order.order_number
     JOIN products demo_product ON demo_product.org_id = i.org_id AND demo_product.product_id = i.product_id
     JOIN products my_product ON my_product.org_id = $1 AND my_product.name = demo_product.name
     WHERE i.org_id = $2`,
  ],
];
