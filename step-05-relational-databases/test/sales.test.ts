import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { COPIES, DEMO_COMPANY } from "../scripts/demo-copies";
import { withReadOnlyDb } from "../src/db";
import { QUESTION_NAMES } from "../src/sales";
import { newSignedInUser, type SignedIn } from "./auth";
import { callTool, rpc } from "./mcp";

// Real SQL on a real Postgres (the step-05-test branch), through the real MCP endpoint.
//
// demo:  a company with a copy of the demo sales.
// small: a company with three orders, small enough to work every answer out by hand:
//   B-1  2026-01-10  Ann  10 Apple at 10 + 2 Milk at 50 = 200
//   B-2  2026-02-05  Ann   5 Apple at 12                =  60
//   B-3  2026-02-20  Ben   1 Milk at 50                 =  50
//   Honey is in the catalog and was never sold.
// empty: a company with no sales at all.
let demo: SignedIn;
let small: SignedIn;
let empty: SignedIn;

beforeAll(async () => {
  [demo, small, empty] = await Promise.all([newSignedInUser("demo"), newSignedInUser("small"), newSignedInUser("empty")]);
  const db = await connect();
  try {
    for (const [, sql] of COPIES) await db.query(sql, [demo.orgId, DEMO_COMPANY]);
    await seedSmallCompany(db, small.orgId);
  } finally {
    await db.end();
  }
}, 60_000);

// A direct connection for setting up data. It needs its own error listener, like the one in
// src/db.ts: closing the socket raises an 'error' event, which would fail the run.
async function connect(): Promise<Client> {
  const db = new Client({ connectionString: env.DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  return db;
}

async function seedSmallCompany(db: Client, orgId: string) {
  const id = async (sql: string, values: unknown[]) => (await db.query<{ id: number }>(sql, [orgId, ...values])).rows[0]!.id;
  const category = (name: string) => id("INSERT INTO categories (org_id, name) VALUES ($1, $2) RETURNING category_id AS id", [name]);
  const product = (categoryId: number, name: string, price: number) =>
    id("INSERT INTO products (org_id, category_id, name, list_price) VALUES ($1, $2, $3, $4) RETURNING product_id AS id", [categoryId, name, price]);
  const customer = (name: string, email: string, city: string) =>
    id("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, $4) RETURNING customer_id AS id", [name, email, city]);
  const order = async (number: string, date: string, customerId: number, items: [product: number, quantity: number, price: number][]) => {
    const orderId = await id(
      "INSERT INTO orders (org_id, order_number, order_date, customer_id) VALUES ($1, $2, $3, $4) RETURNING order_id AS id",
      [number, date, customerId],
    );
    for (const item of items) {
      await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)", [orgId, orderId, ...item]);
    }
  };
  const fruit = await category("Fruit");
  const dairy = await category("Dairy");
  const apple = await product(fruit, "Apple", 12);
  const milk = await product(dairy, "Milk", 50);
  await product(dairy, "Honey", 90);
  const ann = await customer("Ann", "ann@example.test", "Lahore");
  const ben = await customer("Ben", "ben@example.test", "Quetta");
  await order("B-1", "2026-01-10", ann, [[apple, 10, 10], [milk, 2, 50]]);
  await order("B-2", "2026-02-05", ann, [[apple, 5, 12]]);
  await order("B-3", "2026-02-20", ben, [[milk, 1, 50]]);
}

type AnswerResult = { rows: Record<string, string | number | null>[]; truncated: boolean };
async function ask(user: SignedIn, args: Record<string, unknown>): Promise<AnswerResult> {
  const result = await callTool(user.token, "answer_business_question", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as AnswerResult;
}

it("runs against the test branch, never the dev branch", () => {
  expect(env.DATABASE_URL).toBe(env.TEST_DATABASE_URL);
});

describe.concurrent("answer_business_question gives the answers worked out by hand", () => {
  const expected: Record<(typeof QUESTION_NAMES)[number], unknown[]> = {
    monthly_revenue: [{ month: "2026-01", revenue: 200 }, { month: "2026-02", revenue: 110 }],
    top_products: [{ product: "Apple", units: 15, revenue: 160 }, { product: "Milk", units: 3, revenue: 150 }],
    top_customers: [
      { customer: "Ann", city: "Lahore", orders: 2, revenue: 260 },
      { customer: "Ben", city: "Quetta", orders: 1, revenue: 50 },
    ],
    revenue_by_category: [{ category: "Fruit", revenue: 160 }, { category: "Dairy", revenue: 150 }],
    revenue_by_city: [{ city: "Lahore", customers: 1, revenue: 260 }, { city: "Quetta", customers: 1, revenue: 50 }],
    average_order_value: [{ orders: 3, revenue: 310, average_order_value: 103.33 }],
    orders_per_month: [{ month: "2026-01", orders: 1 }, { month: "2026-02", orders: 2 }],
    repeat_customers: [{ customer: "Ann", orders: 2, revenue: 260 }],
    products_not_sold: [{ product: "Honey", list_price: 90, last_sold: null }],
    largest_orders: [
      { order_number: "B-1", order_date: "2026-01-10", customer: "Ann", revenue: 200 },
      { order_number: "B-2", order_date: "2026-02-05", customer: "Ann", revenue: 60 },
      { order_number: "B-3", order_date: "2026-02-20", customer: "Ben", revenue: 50 },
    ],
  };
  it.each(QUESTION_NAMES)("%s", async (question) => {
    expect((await ask(small, { question })).rows).toEqual(expected[question]);
  });

  it("includes both the first and the last day of a period", async () => {
    const { rows } = await ask(small, { question: "average_order_value", from: "2026-01-10", to: "2026-02-05" });
    expect(rows).toEqual([{ orders: 2, revenue: 260, average_order_value: 130 }]);
  });

  it("lists products that stopped selling, with the last sale date", async () => {
    const { rows } = await ask(small, { question: "products_not_sold", from: "2026-02-10" });
    expect(rows).toEqual([
      { product: "Honey", list_price: 90, last_sold: null },
      { product: "Apple", list_price: 12, last_sold: "2026-02-05" },
    ]);
  });

  it("says when there are more rows than the limit", async () => {
    const answer = await ask(small, { question: "largest_orders", limit: 1 });
    expect(answer.rows).toHaveLength(1);
    expect(answer.truncated).toBe(true);
  });
});

describe("the migrations keep every sale", () => {
  it("gives the total added up from the spreadsheet file without SQL", async () => {
    const { rows } = await ask(demo, { question: "average_order_value" });
    expect(rows[0]).toMatchObject({ orders: 107, revenue: 1250010 });
  });
});

describe("compare_designs", () => {
  it("shows the customer with two cities and the sales the spreadsheet report skips", async () => {
    const result = await callTool(demo.token, "compare_designs", { question: "revenue_by_city" });
    const c = result.structuredContent as {
      flatTotal: number; normalizedTotal: number;
      differences: { label: string; flat: number | null; normalized: number | null }[];
      anomalies: { problem: string; examples: string[] }[];
    };
    expect(c.normalizedTotal).toBe(1250010);
    // The four multi-product rows: 12,500 + 10,430 + 8,450 + 4,440 = 35,820.
    expect(c.flatTotal).toBe(1250010 - 35820);
    expect(c.differences.find((d) => d.label === "Karachi")).toMatchObject({ normalized: null });
    expect(c.anomalies).toHaveLength(5);
    expect(c.anomalies[0]!.examples).toEqual(["Karachi Foods: Karachi on 54 rows, Hyderabad on 17 rows"]);
  });
});

describe("describe_schema", () => {
  it("describes the five tables with their keys, and nothing else", async () => {
    const result = await callTool(small.token, "describe_schema", {});
    const { tables } = result.structuredContent as { tables: { table: string; rows: number; keysAndRules: string[] }[] };
    expect(tables.map((t) => [t.table, t.rows])).toEqual([
      ["categories", 2], ["customers", 2], ["order_items", 4], ["orders", 3], ["products", 3],
    ]);
    const orders = tables.find((t) => t.table === "orders")!;
    expect(orders.keysAndRules).toContain("PRIMARY KEY (org_id, order_id)");
    expect(orders.keysAndRules).toContain("FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)");
  });
});

describe.concurrent("tenant isolation: a company only ever sees its own sales", () => {
  it.each(QUESTION_NAMES)("%s tells a company with no sales nothing", async (question) => {
    const { rows } = await ask(empty, { question });
    if (question === "average_order_value") expect(rows).toEqual([{ orders: 0, revenue: 0, average_order_value: null }]);
    else expect(rows).toEqual([]);
  });

  it.each(["revenue_by_city", "revenue_by_product", "revenue_by_category"])("compare_designs %s tells it nothing either", async (question) => {
    const result = await callTool(empty.token, "compare_designs", { question });
    expect(result.structuredContent).toMatchObject({ flatTotal: 0, normalizedTotal: 0, differences: [], anomalies: [] });
  });

  it("counts none of the other companies' rows in describe_schema", async () => {
    const result = await callTool(empty.token, "describe_schema", {});
    const { tables } = result.structuredContent as { tables: { rows: number }[] };
    expect(tables.map((t) => t.rows)).toEqual([0, 0, 0, 0, 0]);
  });

  it("won't let one company's order point at another company's customer", async () => {
    const db = await connect();
    try {
      await expect(
        db.query(
          `INSERT INTO orders (org_id, customer_id, order_number, order_date)
           SELECT $1, customer_id, 'STOLEN-1', '2026-01-01' FROM customers WHERE org_id = $2 LIMIT 1`,
          [empty.orgId, small.orgId],
        ),
      ).rejects.toThrow(/foreign key/);
    } finally {
      await db.end();
    }
  });
});

describe.concurrent("the model can't run its own SQL", () => {
  it.each([
    ["an unknown question", { question: "SELECT * FROM customers" }],
    ["SQL in a date", { question: "monthly_revenue", from: "2026-01-01'; DROP TABLE orders; --" }],
    ["a period that ends before it starts", { question: "monthly_revenue", from: "2026-03-01", to: "2026-01-01" }],
    ["a limit over 50", { question: "top_products", limit: 1000 }],
  ])("refuses %s", async (_name, args) => {
    expect((await callTool(small.token, "answer_business_question", args)).isError).toBe(true);
  });

  it("refuses to write, even if a tool's SQL tried to", async () => {
    await expect(withReadOnlyDb((db) => db.query("DELETE FROM order_items"))).rejects.toThrow(/read-only transaction/);
  });

  it("marks every tool read-only and offers no company or SQL input", async () => {
    const { tools } = (await rpc(small.token, "tools/list")).result as {
      tools: { name: string; annotations?: { readOnlyHint?: boolean }; inputSchema: { properties?: object } }[];
    };
    expect(tools.map((t) => t.name).sort()).toEqual([
      "answer_business_question", "compare_designs", "describe_schema", "list_company_members",
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(Object.keys(tool.inputSchema.properties ?? {}).join()).not.toMatch(/org|company|user|sql/i);
    }
  });
});
