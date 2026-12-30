import type { Client } from "pg";
import type { SummaryGroup } from "./widget-data";

// Every SQL statement that reads sales is written out in this file and in orders.ts. The
// model picks a question by name and fills in dates and a limit; it never sends SQL. Values travel as
// $1, $2... parameters, so a value can never become part of the statement.
//
// $1 is always the signed-in user's company, from the verified token. Every table read is
// filtered by it, and row-level security (migration 008) filters again behind it. Keep both:
// the filter also lets Postgres use the indexes, and a second lock is only a second lock
// while the first one works.

export type Row = Record<string, string | number | null>;

// ---------------------------------------------------------------- describe_schema

export type TableDescription = {
  table: string;
  purpose: string | null;
  rows: number;
  columns: { name: string; type: string; required: boolean; note: string | null }[];
  keysAndRules: string[];
};

// Tables about running the server, and the policies, which have a search tool of their own. They
// hold no sales, so this answer leaves them out.
const NOT_SALES = `'schema_migrations', 'tenants', 'company_settings', 'company_playbooks', 'policy_documents', 'policy_passages', 'imports', 'import_failures', 'sales_reports', 'sales_events', 'audit_log'`;

const COLUMNS_SQL = `
  SELECT c.relname AS "table", obj_description(c.oid, 'pg_class') AS purpose,
         a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
         a.attnotnull AS required, col_description(c.oid, a.attnum) AS note
  FROM pg_class c
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname NOT IN (${NOT_SALES})
  ORDER BY c.relname, a.attnum`;

// p, f, u and c are primary keys, foreign keys, unique rules and checks. NOT NULL is
// already on each column, so it is left out here.
const RULES_SQL = `
  SELECT c.relname AS "table", pg_get_constraintdef(k.oid) AS rule
  FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
  WHERE c.relnamespace = 'public'::regnamespace AND k.contype IN ('p', 'f', 'u', 'c')
    AND c.relname NOT IN (${NOT_SALES})
  ORDER BY c.relname, array_position(ARRAY['p', 'f', 'u', 'c'], k.contype::text), k.conname`;

const ROW_COUNTS_SQL = `
  SELECT 'customers' AS "table", count(*)::int AS rows FROM customers WHERE org_id = $1
  UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
  UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
  UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
  UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`;

// Tables, columns, keys and rules, read from Postgres's own catalog so they always match
// the live database. No sample rows: they would make the answer long and add nothing.
export async function describeSchema(db: Client, orgId: string): Promise<TableDescription[]> {
  const columns = await db.query<{
    table: string; purpose: string | null; name: string; type: string; required: boolean; note: string | null;
  }>(COLUMNS_SQL);
  const rules = await db.query<{ table: string; rule: string }>(RULES_SQL);
  const counts = await db.query<{ table: string; rows: number }>(ROW_COUNTS_SQL, [orgId]);

  const tables = new Map<string, TableDescription>();
  for (const { table, purpose, name, type, required, note } of columns.rows) {
    const entry = tables.get(table) ?? {
      table,
      purpose,
      rows: counts.rows.find((c) => c.table === table)?.rows ?? 0,
      columns: [],
      keysAndRules: rules.rows.filter((r) => r.table === table).map((r) => r.rule),
    };
    entry.columns.push({ name, type, required, note });
    tables.set(table, entry);
  }
  return [...tables.values()];
}

// ------------------------------------------------------- answer_business_question

// One row per order line in the date range. Most questions below are a GROUP BY over it.
// $2 and $3 are the optional first and last day; NULL means no limit on that side.
const LINES = `
  WITH lines AS (
    SELECT o.order_id, o.order_number, o.order_date, o.customer_id, i.product_id, i.quantity,
           i.quantity * i.unit_price AS amount
    FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
  )`;

export const QUESTION_NAMES = [
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "orders_per_month",
  "repeat_customers",
  "products_not_sold",
  "largest_orders",
] as const;
export type QuestionName = (typeof QUESTION_NAMES)[number];

// about is shown to the model with the answer, so it can say exactly what was measured.
// Money is numeric in the database (exact) and becomes a plain number only at the end.
const QUESTIONS: Record<QuestionName, { about: string; sql: string }> = {
  revenue_by_category: {
    about: "Revenue per product category, highest first",
    sql: `${LINES}
      SELECT g.name AS category, sum(l.amount)::float8 AS revenue
      FROM lines l
      JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
      JOIN categories g ON g.org_id = $1 AND g.category_id = p.category_id
      GROUP BY g.category_id, g.name ORDER BY revenue DESC, category LIMIT $4`,
  },
  revenue_by_city: {
    about: "Revenue per customer city (the customer's current city), highest first",
    sql: `${LINES}
      SELECT c.city, count(DISTINCT c.customer_id)::int AS customers, sum(l.amount)::float8 AS revenue
      FROM lines l JOIN customers c ON c.org_id = $1 AND c.customer_id = l.customer_id
      GROUP BY c.city ORDER BY revenue DESC, c.city LIMIT $4`,
  },
  average_order_value: {
    about: "Number of orders, total revenue and average revenue per order",
    // Divide by orders, not lines: an order with three products is still one order.
    sql: `${LINES}
      SELECT count(DISTINCT order_id)::int AS orders, coalesce(sum(amount), 0)::float8 AS revenue,
             round(sum(amount) / nullif(count(DISTINCT order_id), 0), 2)::float8 AS average_order_value
      FROM lines LIMIT $4`,
  },
  orders_per_month: {
    about: "Number of orders per month, oldest first",
    sql: `${LINES}
      SELECT to_char(order_date, 'YYYY-MM') AS month, count(DISTINCT order_id)::int AS orders
      FROM lines GROUP BY 1 ORDER BY 1 LIMIT $4`,
  },
  repeat_customers: {
    about: "Customers with more than one order, most orders first",
    sql: `${LINES}
      SELECT c.name AS customer, count(DISTINCT l.order_id)::int AS orders, sum(l.amount)::float8 AS revenue
      FROM lines l JOIN customers c ON c.org_id = $1 AND c.customer_id = l.customer_id
      GROUP BY c.customer_id, c.name HAVING count(DISTINCT l.order_id) > 1
      ORDER BY orders DESC, revenue DESC, customer LIMIT $4`,
  },
  products_not_sold: {
    about: "Catalog products with no sale in the date range (with no dates: never sold), and when each last sold",
    sql: `${LINES}
      SELECT p.name AS product, p.list_price::float8 AS list_price,
             (SELECT to_char(max(o.order_date), 'YYYY-MM-DD')
              FROM order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
              WHERE i.org_id = $1 AND i.product_id = p.product_id) AS last_sold
      FROM products p
      WHERE p.org_id = $1 AND NOT EXISTS (SELECT 1 FROM lines l WHERE l.product_id = p.product_id)
      ORDER BY last_sold NULLS FIRST, product LIMIT $4`,
  },
  largest_orders: {
    about: "Single orders by value, highest first",
    sql: `${LINES}
      SELECT l.order_number, to_char(l.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer,
             sum(l.amount)::float8 AS revenue
      FROM lines l JOIN customers c ON c.org_id = $1 AND c.customer_id = l.customer_id
      GROUP BY l.order_id, l.order_number, l.order_date, c.name ORDER BY revenue DESC, l.order_number LIMIT $4`,
  },
};

export type Answer = { about: string; rows: Row[]; truncated: boolean };

export async function answerQuestion(
  db: Client, orgId: string, question: QuestionName, from: string | undefined, to: string | undefined, limit: number,
): Promise<Answer> {
  const { about, sql } = QUESTIONS[question];
  // Ask for one row more than we show, to know whether there are more.
  const { rows } = await db.query<Row>(sql, [orgId, from ?? null, to ?? null, limit + 1]);
  return { about, rows: rows.slice(0, limit), truncated: rows.length > limit };
}

// ------------------------------------------------------------- get_sales_summary

// Three of step 5's ten questions (monthly_revenue, top_products and top_customers) moved
// here, so the model never has to choose between two tools with the same answer.
// Each row has the same columns, whatever it is grouped by.
const SUMMARIES: Record<SummaryGroup, string> = {
  month: `${LINES}
    SELECT to_char(order_date, 'YYYY-MM') AS label, count(DISTINCT order_id)::int AS orders,
           sum(quantity)::int AS units, sum(amount)::float8 AS revenue
    FROM lines GROUP BY 1 ORDER BY 1 LIMIT $4`,
  product: `${LINES}
    SELECT p.name AS label, count(DISTINCT l.order_id)::int AS orders,
           sum(l.quantity)::int AS units, sum(l.amount)::float8 AS revenue
    FROM lines l JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
    GROUP BY p.product_id, p.name ORDER BY revenue DESC, label LIMIT $4`,
  customer: `${LINES}
    SELECT c.name AS label, count(DISTINCT l.order_id)::int AS orders,
           sum(l.quantity)::int AS units, sum(l.amount)::float8 AS revenue
    FROM lines l JOIN customers c ON c.org_id = $1 AND c.customer_id = l.customer_id
    GROUP BY c.customer_id, c.name ORDER BY revenue DESC, label LIMIT $4`,
};

// The total covers every matching order, not only the rows that fit under the limit.
const SUMMARY_TOTAL_SQL = `${LINES}
  SELECT count(DISTINCT order_id)::int AS orders, coalesce(sum(quantity), 0)::int AS units,
         coalesce(sum(amount), 0)::float8 AS revenue
  FROM lines`;

export type SummaryNumbers = { orders: number; units: number; revenue: number };
export type SalesSummary = { total: SummaryNumbers; rows: ({ label: string } & SummaryNumbers)[]; truncated: boolean };

export async function summarizeSales(
  db: Client, orgId: string, by: SummaryGroup, from: string | undefined, to: string | undefined, limit: number,
): Promise<SalesSummary> {
  const period = [orgId, from ?? null, to ?? null];
  const { rows } = await db.query<SalesSummary["rows"][number]>(SUMMARIES[by], [...period, limit + 1]);
  const total = (await db.query<SummaryNumbers>(SUMMARY_TOTAL_SQL, period)).rows[0]!;
  return { total, rows: rows.slice(0, limit), truncated: rows.length > limit };
}

// ---------------------------------------------------------------- compare_designs

export const COMPARISON_NAMES = ["revenue_by_city", "revenue_by_product", "revenue_by_category"] as const;
export type ComparisonName = (typeof COMPARISON_NAMES)[number];

// The flat query is the one most people would write first. It has to skip cells that hold
// several products, because '3; 4' can't be turned into a number.
const flatRevenueBy = (column: "customer_city" | "product" | "category") => `
  SELECT ${column} AS label, sum(unit_price::numeric * quantity::int)::float8 AS revenue
  FROM staging.flat_sales WHERE org_id = $1 AND product NOT LIKE '%;%'
  GROUP BY 1`;

const normalizedRevenueBy = (label: "c.city" | "p.name" | "g.name") => `
  SELECT ${label} AS label, sum(i.quantity * i.unit_price)::float8 AS revenue
  FROM order_items i
  JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
  JOIN categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
  WHERE i.org_id = $1 GROUP BY 1`;

const COMPARISONS: Record<ComparisonName, { flat: string; normalized: string }> = {
  revenue_by_city: { flat: flatRevenueBy("customer_city"), normalized: normalizedRevenueBy("c.city") },
  revenue_by_product: { flat: flatRevenueBy("product"), normalized: normalizedRevenueBy("p.name") },
  revenue_by_category: { flat: flatRevenueBy("category"), normalized: normalizedRevenueBy("g.name") },
};

// Each query lists real examples of one problem in this company's spreadsheet.
const ANOMALIES: { problem: string; why: string; sql: string }[] = [
  {
    problem: "One customer, several cities (update anomaly)",
    why: "The city is repeated on every row, and only some rows were changed when the customer moved.",
    sql: `SELECT min(customer_name) || ': ' || string_agg(city || ' on ' || n || ' rows', ', ' ORDER BY n DESC) AS example
          FROM (SELECT customer_email, min(customer_name) AS customer_name, customer_city AS city, count(*) AS n
                FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_email, customer_city) t
          GROUP BY customer_email HAVING count(*) > 1 ORDER BY 1 LIMIT 5`,
  },
  {
    problem: "One product, several spellings (update anomaly)",
    why: "The name is typed again on every row, so reports count the spellings as different products.",
    sql: `SELECT string_agg(product || ' on ' || n || ' rows', ', ' ORDER BY n DESC) AS example
          FROM (SELECT product, count(*) AS n FROM staging.flat_sales
                WHERE org_id = $1 AND product NOT LIKE '%;%' GROUP BY product) t
          GROUP BY regexp_replace(lower(product), '[^a-z0-9]', '', 'g') HAVING count(*) > 1 ORDER BY 1 LIMIT 5`,
  },
  {
    problem: "One product, several categories (update anomaly)",
    why: "The category belongs to the product but is stored on every sale, so rows can disagree.",
    sql: `SELECT product || ': ' || string_agg(category || ' on ' || n || ' rows', ', ' ORDER BY n DESC) AS example
          FROM (SELECT product, category, count(*) AS n FROM staging.flat_sales
                WHERE org_id = $1 AND product NOT LIKE '%;%' GROUP BY product, category) t
          GROUP BY product HAVING count(*) > 1 ORDER BY 1 LIMIT 5`,
  },
  {
    problem: "Several products in one cell (breaks first normal form)",
    why: "A quantity such as '3; 4' can't be added up, so the simple report skips these sales.",
    sql: `SELECT order_number || ': ' || product || ' (quantity ' || quantity || ')' AS example
          FROM staging.flat_sales WHERE org_id = $1 AND product LIKE '%;%' ORDER BY 1 LIMIT 5`,
  },
  {
    problem: "A customer known from a single row (delete anomaly)",
    why: "Deleting that one sale would delete the customer's name, email and city too.",
    sql: `SELECT min(customer_name) || ': only on order ' || min(order_number) AS example
          FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_email HAVING count(*) = 1 ORDER BY 1 LIMIT 5`,
  },
];

export type Comparison = {
  flatTotal: number;
  normalizedTotal: number;
  differences: { label: string; flat: number | null; normalized: number | null }[];
  anomalies: { problem: string; why: string; examples: string[] }[];
};

export async function compareDesigns(db: Client, orgId: string, question: ComparisonName): Promise<Comparison> {
  type Total = { label: string; revenue: number };
  const flat = (await db.query<Total>(COMPARISONS[question].flat, [orgId])).rows;
  const normalized = (await db.query<Total>(COMPARISONS[question].normalized, [orgId])).rows;

  const anomalies: Comparison["anomalies"] = [];
  for (const { problem, why, sql } of ANOMALIES) {
    const { rows } = await db.query<{ example: string }>(sql, [orgId]);
    if (rows.length > 0) anomalies.push({ problem, why, examples: rows.map((r) => r.example) });
  }

  const find = (rows: Total[], label: string) => rows.find((r) => r.label === label)?.revenue ?? null;
  const labels = [...new Set([...normalized, ...flat].map((r) => r.label))].sort();
  return {
    flatTotal: sum(flat),
    normalizedTotal: sum(normalized),
    differences: labels
      .map((label) => ({ label, flat: find(flat, label), normalized: find(normalized, label) }))
      .filter((d) => d.flat !== d.normalized),
    anomalies,
  };
}

// Add up in whole paisa, so adding decimals can't leave a stray 0.0000001.
function sum(rows: { revenue: number }[]): number {
  return rows.reduce((total, r) => total + Math.round(r.revenue * 100), 0) / 100;
}
