import type { Client } from "pg";

// Copies the demo company's sales into another company. Used by seed-my-company.ts and by
// the tests, so the tests check the same copy you run.

export const DEMO_COMPANY = "demo-company";

// With row-level security, a transaction sees one company at a time, so one INSERT ... SELECT
// can't read from the demo company and write to yours. Each table is copied in two moves
// instead: read as the demo company, then write as yours. The owner could skip the policies
// on Neon, but these queries don't depend on that.
//
// Parents come before children. IDs are generated, so the copies get new ones, and each child
// finds its new parent by the name, email or order number that identifies it for people.
// In read, $1 is the demo company. In write, $1 is your company and $2 the rows as JSON.
const COPIES: { table: string; read: string; write: string }[] = [
  {
    table: "staging.flat_sales",
    read: `SELECT order_number, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity
           FROM staging.flat_sales WHERE org_id = $1 ORDER BY line_id`,
    write: `INSERT INTO staging.flat_sales (org_id, order_number, order_date, customer_name, customer_email,
                                            customer_city, product, category, unit_price, quantity)
            SELECT $1, r.* FROM jsonb_to_recordset($2::jsonb) AS r (order_number text, order_date text, customer_name text,
              customer_email text, customer_city text, product text, category text, unit_price text, quantity text)`,
  },
  {
    table: "customers",
    read: `SELECT name, email, city FROM customers WHERE org_id = $1 ORDER BY customer_id`,
    write: `INSERT INTO customers (org_id, name, email, city)
            SELECT $1, r.* FROM jsonb_to_recordset($2::jsonb) AS r (name text, email text, city text)`,
  },
  {
    table: "categories",
    read: `SELECT name FROM categories WHERE org_id = $1 ORDER BY category_id`,
    write: `INSERT INTO categories (org_id, name) SELECT $1, r.name FROM jsonb_to_recordset($2::jsonb) AS r (name text)`,
  },
  {
    table: "products",
    // Not the embeddings: scripts/embed.ts makes those, once per company.
    read: `SELECT c.name AS category, p.name, p.list_price, p.description
           FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
           WHERE p.org_id = $1 ORDER BY p.product_id`,
    write: `INSERT INTO products (org_id, category_id, name, list_price, description)
            SELECT $1, c.category_id, r.name, r.list_price, r.description
            FROM jsonb_to_recordset($2::jsonb) AS r (category text, name text, list_price numeric, description text)
            JOIN categories c ON c.org_id = $1 AND c.name = r.category`,
  },
  {
    table: "orders",
    // Dates travel as text, so no time zone can move them by a day.
    read: `SELECT c.email, o.order_number, o.order_date::text AS order_date
           FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
           WHERE o.org_id = $1 ORDER BY o.order_id`,
    write: `INSERT INTO orders (org_id, customer_id, order_number, order_date)
            SELECT $1, c.customer_id, r.order_number, r.order_date
            FROM jsonb_to_recordset($2::jsonb) AS r (email text, order_number text, order_date date)
            JOIN customers c ON c.org_id = $1 AND c.email = r.email ORDER BY r.order_date, r.order_number`,
  },
  {
    table: "order_items",
    read: `SELECT o.order_number, p.name AS product, i.quantity, i.unit_price
           FROM order_items i
           JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
           JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
           WHERE i.org_id = $1`,
    write: `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
            SELECT $1, o.order_id, p.product_id, r.quantity, r.unit_price
            FROM jsonb_to_recordset($2::jsonb) AS r (order_number text, product text, quantity integer, unit_price numeric)
            JOIN orders o ON o.org_id = $1 AND o.order_number = r.order_number
            JOIN products p ON p.org_id = $1 AND p.name = r.product`,
  },
];

// The scripts' version of forTenant in src/db.ts: which company the open transaction acts for.
export async function actAs(db: Client, orgId: string): Promise<void> {
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

// Call it inside a transaction: you get the whole copy or none of it.
export async function copyDemoSales(db: Client, orgId: string): Promise<{ table: string; rows: number }[]> {
  const copied: { table: string; rows: number }[] = [];
  for (const { table, read, write } of COPIES) {
    await actAs(db, DEMO_COMPANY);
    const { rows } = await db.query(read, [DEMO_COMPANY]);
    await actAs(db, orgId);
    const { rowCount } = await db.query(write, [orgId, JSON.stringify(rows)]);
    // A join that matched nothing would lose rows quietly, so count them.
    if (rowCount !== rows.length) throw new Error(`${table}: read ${rows.length} rows but wrote ${rowCount}.`);
    copied.push({ table, rows: rows.length });
  }
  return copied;
}
