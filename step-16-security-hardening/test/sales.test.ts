import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoSales } from "../scripts/demo-copies";
import { forTenant } from "../src/db";
import { QUESTION_NAMES } from "../src/sales";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, seedCompany, SMALL } from "./db";
import { callTool, rpc } from "./mcp";

// Real SQL on a real Postgres (the shared test branch), through the real MCP endpoint.
// demo has a copy of the demo sales, small has the three orders in test/db.ts, and empty has
// no sales at all. Keeping companies apart has its own file: tenant-isolation.test.ts.
let demo: SignedIn;
let small: SignedIn;
let empty: SignedIn;

beforeAll(async () => {
  [demo, small, empty] = await Promise.all([newSignedInUser("demo"), newSignedInUser("small"), newSignedInUser("empty")]);
  await asOwner(async (db) => {
    await db.query("BEGIN");
    await copyDemoSales(db, demo.orgId);
    await db.query("COMMIT");
    await seedCompany(db, small.orgId, SMALL);
  });
}, 180_000);

type AnswerResult = { rows: Record<string, string | number | null>[]; truncated: boolean };
async function ask(user: SignedIn, args: Record<string, unknown>): Promise<AnswerResult> {
  const result = await callTool(user.token, "answer_business_question", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as AnswerResult;
}

describe.concurrent("answer_business_question gives the answers worked out by hand", () => {
  const expected: Record<(typeof QUESTION_NAMES)[number], unknown[]> = {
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

describe.concurrent("get_sales_summary gives the totals worked out by hand", () => {
  const total = { orders: 3, units: 18, revenue: 310 };
  it.each([
    ["month", [{ label: "2026-01", orders: 1, units: 12, revenue: 200 }, { label: "2026-02", orders: 2, units: 6, revenue: 110 }]],
    ["product", [{ label: "Apple", orders: 2, units: 15, revenue: 160 }, { label: "Milk", orders: 2, units: 3, revenue: 150 }]],
    ["customer", [{ label: "Ann", orders: 2, units: 17, revenue: 260 }, { label: "Ben", orders: 1, units: 1, revenue: 50 }]],
  ])("by %s", async (by, rows) => {
    const result = await callTool(small.token, "get_sales_summary", { by });
    expect(result.structuredContent).toMatchObject({ total, rows, truncated: false });
  });

  it("keeps the total for the whole period when the rows are cut short", async () => {
    const result = await callTool(small.token, "get_sales_summary", { by: "product", limit: 1 });
    expect(result.structuredContent).toMatchObject({ total, truncated: true });
    expect(result.structuredContent!.rows).toHaveLength(1);
  });

  it("tells a company with no sales nothing", async () => {
    const result = await callTool(empty.token, "get_sales_summary", { by: "customer" });
    expect(result.structuredContent).toMatchObject({ total: { orders: 0, units: 0, revenue: 0 }, rows: [] });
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
    // As the owner, so it is the foreign key that refuses and not a policy.
    await expect(
      asOwner((db) =>
        db.query(
          `INSERT INTO orders (org_id, customer_id, order_number, order_date)
           SELECT $1, customer_id, 'STOLEN-1', '2026-01-01' FROM customers WHERE org_id = $2 LIMIT 1`,
          [empty.orgId, small.orgId],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
  });
});

describe.concurrent("the model can't run its own SQL", () => {
  it.each([
    ["an unknown question", { question: "SELECT * FROM customers" }],
    ["SQL in a date", { question: "orders_per_month", from: "2026-01-01'; DROP TABLE orders; --" }],
    ["a period that ends before it starts", { question: "orders_per_month", from: "2026-03-01", to: "2026-01-01" }],
    ["a limit over 50", { question: "largest_orders", limit: 1000 }],
  ])("refuses %s", async (_name, args) => {
    expect((await callTool(small.token, "answer_business_question", args)).isError).toBe(true);
  });

  it("refuses a write in a read tool's transaction, even one the role is allowed", async () => {
    const insert = "INSERT INTO orders (org_id, customer_id, order_number, order_date) VALUES ($1, 1, 'X', '2026-01-01')";
    await expect(forTenant(small, (db) => db.query(insert, [small.orgId]))).rejects.toThrow(/read-only transaction/);
  });

  it("marks only the thirteen writing tools as writing, and offers no company or SQL input", async () => {
    const { tools } = (await rpc(small.token, "tools/list")).result as {
      tools: { name: string; annotations?: Record<string, boolean>; inputSchema: { properties?: object } }[];
    };
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders", "clear_draft", "compare_designs", "create_order", "describe_schema", "find_products", "generate_sales_report",
      "get_company_settings", "get_import_status", "get_report_status", "get_sales_summary", "invite_member", "list_company_members", "list_my_companies", "list_orders", "list_recent_events",
      "open_order_form", "remove_member", "search_sales_policy", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings", "view_draft",
    ]);
    const writers = ["add_policy_document", "add_to_draft", "approve_report", "start_sales_report", "generate_sales_report", "bulk_import_orders", "clear_draft", "submit_draft", "create_order", "invite_member", "remove_member", "update_company_playbook", "update_company_settings"];
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!writers.includes(tool.name));
      expect(Object.keys(tool.inputSchema.properties ?? {}).join()).not.toMatch(/org|company|user|sql/i);
    }
    const hintsOf = (name: string) => tools.find((t) => t.name === name)!.annotations;
    // These only add something. submit_draft adds an order too, but only once per draft. The others overwrite or take away, so apps may ask first.
    for (const name of ["add_to_draft", "create_order", "invite_member"]) expect(hintsOf(name), name).toMatchObject({ destructiveHint: false, idempotentHint: false });
    // The same goes for a file of orders, and for a report and its approval.
    for (const name of ["submit_draft", "bulk_import_orders", "start_sales_report", "generate_sales_report", "approve_report"]) expect(hintsOf(name), name).toMatchObject({ destructiveHint: false, idempotentHint: true });
    for (const name of ["add_policy_document", "clear_draft", "remove_member", "update_company_playbook", "update_company_settings"]) expect(hintsOf(name), name).toMatchObject({ destructiveHint: true });
  });
});
