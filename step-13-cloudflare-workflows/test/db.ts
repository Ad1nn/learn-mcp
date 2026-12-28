import { env } from "cloudflare:workers";
import { Client } from "pg";
import { testEmbedder, toVector } from "../src/embeddings";
import { embedRules, saveDocument, splitIntoRules } from "../src/policies";
import type { SignedIn } from "./auth";

// The tests' own connections. The OWNER sets up data and, because Neon lets it skip
// row-level security, sees every company: the tests use that to know the truth. The
// CONNECTOR is the role the Worker uses.

async function using<T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString });
  // Closing the socket raises an 'error' event, which would fail the run without a listener.
  db.on("error", () => {});
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end().catch(() => {});
  }
}

type Database = SignedIn["database"];
const OWNER_URLS: Record<Database, string> = { HYPERDRIVE: env.TEST_OWNER_URL, HYPERDRIVE_ENTERPRISE: env.ENTERPRISE_TEST_OWNER_URL };
export const asOwner = <T>(work: (db: Client) => Promise<T>, database: Database = "HYPERDRIVE") => using(OWNER_URLS[database], work);
export const asConnector = <T>(work: (db: Client) => Promise<T>, database: Database = "HYPERDRIVE") =>
  using(env[database].connectionString, work);

// What scripts/make-enterprise.ts does on the live database.
export async function makeEnterprise(user: SignedIn): Promise<void> {
  await asOwner((db) =>
    db.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [user.orgId]),
  );
  user.database = "HYPERDRIVE_ENTERPRISE";
}

type Line = [product: "Apple" | "Milk", quantity: number, price: number];
export type SmallCompany = {
  prices: { Apple: number; Milk: number; Honey: number };
  customers: { name: string; email: string; city: string }[];
  orders: { number: string; date: string; customer: string; lines: Line[] }[];
  // One rule per line. Both companies have a rule on the same subject, with their own names in it.
  policy: string;
};

const DESCRIPTIONS = {
  Apple: "A sweet fruit for a snack.", Milk: "A white drink for tea.", Honey: "A sweet spread for bread.",
};

// Small enough to work every answer out by hand:
//   B-1  2026-01-10  Ann  10 Apple at 10 + 2 Milk at 50 = 200
//   B-2  2026-02-05  Ann   5 Apple at 12                =  60
//   B-3  2026-02-20  Ben   1 Milk at 50                 =  50
//   Honey is in the catalog and was never sold.
export const SMALL: SmallCompany = {
  prices: { Apple: 12, Milk: 50, Honey: 90 },
  customers: [
    { name: "Ann", email: "ann@example.test", city: "Lahore" },
    { name: "Ben", email: "ben@example.test", city: "Quetta" },
  ],
  orders: [
    { number: "B-1", date: "2026-01-10", customer: "Ann", lines: [["Apple", 10, 10], ["Milk", 2, 50]] },
    { number: "B-2", date: "2026-02-05", customer: "Ann", lines: [["Apple", 5, 12]] },
    { number: "B-3", date: "2026-02-20", customer: "Ben", lines: [["Milk", 1, 50]] },
  ],
  policy: "# Discounts\n\n1. A discount above 10% needs approval from Ann in Lahore.\n2. Returned goods go to Ben in Quetta.",
};

// The rival sells the same products, at other prices, to other customers. The same names on
// both sides matter: a query that forgets its company could otherwise be right by luck.
export const RIVAL: SmallCompany = {
  prices: { Apple: 700, Milk: 800, Honey: 900 },
  customers: [
    { name: "Zara", email: "zara@rival.test", city: "Gwadar" },
    { name: "Yusuf", email: "yusuf@rival.test", city: "Skardu" },
  ],
  orders: [
    { number: "R-1", date: "2026-01-15", customer: "Zara", lines: [["Apple", 1, 700]] },
    { number: "R-2", date: "2026-02-15", customer: "Yusuf", lines: [["Milk", 4, 800], ["Apple", 2, 700]] },
  ],
  policy: "# Discounts\n\n1. A discount above 25% needs approval from Zara in Gwadar.\n2. Returned goods go to Yusuf in Skardu.",
};

export async function seedCompany(db: Client, orgId: string, company: SmallCompany): Promise<void> {
  const id = async (sql: string, values: unknown[]) => (await db.query<{ id: number }>(sql, [orgId, ...values])).rows[0]!.id;
  const products: Record<string, number> = {};
  const customers: Record<string, number> = {};
  for (const [category, names] of Object.entries({ Fruit: ["Apple"], Dairy: ["Milk", "Honey"] } as const)) {
    const categoryId = await id("INSERT INTO categories (org_id, name) VALUES ($1, $2) RETURNING category_id AS id", [category]);
    for (const name of names) {
      products[name] = await id(
        `INSERT INTO products (org_id, category_id, name, list_price, description, description_embedding, description_model)
         VALUES ($1, $2, $3, $4, $5, $6::vector, $7) RETURNING product_id AS id`,
        [categoryId, name, company.prices[name], DESCRIPTIONS[name], toVector((await testEmbedder.embed([DESCRIPTIONS[name]]))[0]!), testEmbedder.model],
      );
    }
  }
  for (const c of company.customers) {
    customers[c.name] = await id(
      "INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, $4) RETURNING customer_id AS id",
      [c.name, c.email, c.city],
    );
  }
  for (const o of company.orders) {
    const orderId = await id(
      "INSERT INTO orders (org_id, order_number, order_date, customer_id) VALUES ($1, $2, $3, $4) RETURNING order_id AS id",
      [o.number, o.date, customers[o.customer]],
    );
    for (const [product, quantity, price] of o.lines) {
      await db.query(
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)",
        [orgId, orderId, products[product], quantity, price],
      );
    }
  }
  const doc = { file: "discounts.md", title: "Discounts", rules: splitIntoRules(company.policy) };
  await saveDocument(db, { orgId, userId: "seed" }, doc, await embedRules(testEmbedder, doc), testEmbedder.model);
}
