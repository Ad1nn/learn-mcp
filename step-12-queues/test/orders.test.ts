import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoSales } from "../scripts/demo-copies";
import { forTenant } from "../src/db";
import { createOrder } from "../src/orders";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, seedCompany, SMALL } from "./db";
import { callTool, type ToolResult } from "./mcp";

// small gets new orders. busy has the same three orders and must keep exactly those: it is
// where refused orders are tried. demo has a copy of the 107 demo orders.
let demo: SignedIn;
let small: SignedIn;
let busy: SignedIn;

beforeAll(async () => {
  [demo, small, busy] = await Promise.all([newSignedInUser("demo"), newSignedInUser("small"), newSignedInUser("busy")]);
  await asOwner(async (db) => {
    await db.query("BEGIN");
    await copyDemoSales(db, demo.orgId);
    await db.query("COMMIT");
    await seedCompany(db, small.orgId, SMALL);
    await seedCompany(db, busy.orgId, SMALL);
  });
}, 180_000);

type Page = { matching: { orders: number; revenue: number }; orders: { orderNumber: string; total: number }[]; nextCursor: string | null };
async function list(user: SignedIn, args: Record<string, unknown> = {}): Promise<Page> {
  const result = await callTool(user.token, "list_orders", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as Page;
}
const numbers = (page: Page) => page.orders.map((o) => o.orderNumber);
const problem = (result: ToolResult) => {
  expect(result.isError).toBe(true);
  return result.content[0]!.text;
};

describe("list_orders", () => {
  it("lists the newest first, with each order's total", async () => {
    const page = await list(busy);
    expect(page.orders.map((o) => [o.orderNumber, o.total])).toEqual([["B-3", 50], ["B-2", 60], ["B-1", 200]]);
    expect(page).toMatchObject({ matching: { orders: 3, revenue: 310 }, nextCursor: null });
  });

  it("pages through every order exactly once", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Page = await list(demo, { limit: 25, ...(cursor ? { cursor } : {}) });
      expect(page.matching).toEqual({ orders: 107, revenue: 1250010 });
      seen.push(...numbers(page));
      cursor = page.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(5);
    expect(seen).toHaveLength(107);
    expect(new Set(seen).size).toBe(107);
  });

  it.each([
    ["customer, in any letter case", { customer: "aNN" }, ["B-2", "B-1"]],
    ["customer's email", { customer: "ben@example.test" }, ["B-3"]],
    ["product, keeping the order's full total", { product: "Milk" }, ["B-3", "B-1"]],
    ["period, both ends included", { from: "2026-01-10", to: "2026-02-05" }, ["B-2", "B-1"]],
  ])("filters by %s", async (_name, filters, expected) => {
    const page = await list(busy, filters);
    expect(numbers(page)).toEqual(expected);
    if (expected.includes("B-1")) expect(page.orders.at(-1)!.total).toBe(200);
  });

  it("explains a made-up cursor and an unknown name", async () => {
    expect(problem(await callTool(busy.token, "list_orders", { cursor: "bm90IGEgY3Vyc29y" }))).toMatch(/cursor isn't valid/);
    expect(problem(await callTool(busy.token, "list_orders", { customer: "Nobody" }))).toMatch(/Customer not found.*Ann; Ben/);
  });
});

describe("create_order", () => {
  it("saves the order with today's prices and who recorded it", async () => {
    const result = await callTool(small.token, "create_order", {
      customer: "ann",
      orderDate: "2026-03-01",
      items: [{ product: "apple", quantity: 3 }, { product: "Honey", quantity: 1 }],
    });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(result.structuredContent).toEqual({
      orderNumber: "SO-1001", orderDate: "2026-03-01", customer: "Ann", currency: "PKR", total: 126,
      items: [
        { product: "Apple", quantity: 3, unitPrice: 12, amount: 36 },
        { product: "Honey", quantity: 1, unitPrice: 90, amount: 90 },
      ],
    });
    expect((await list(small)).orders[0]).toMatchObject({ orderNumber: "SO-1001", total: 126 });
    const { rows } = await asOwner((db) =>
      db.query("SELECT org_id, created_by FROM orders WHERE org_id = $1 AND order_number = 'SO-1001'", [small.orgId]),
    );
    expect(rows).toEqual([{ org_id: small.orgId, created_by: small.userId }]);
  });

  it("continues the company's own numbers, also when several orders arrive at once", async () => {
    const order = { customer: "Karachi Foods", items: [{ product: "Black Tea 950g", quantity: 1 }] };
    const results = await Promise.all(Array.from({ length: 5 }, () => callTool(demo.token, "create_order", order)));
    expect(results.map((r) => r.structuredContent?.orderNumber).sort()).toEqual(["SO-1118", "SO-1119", "SO-1120", "SO-1121", "SO-1122"]);
  });

  const line = { product: "Milk", quantity: 1 };
  it.each([
    ["an unknown customer", { customer: "Nobody", items: [line] }, /Customer not found.*Ann; Ben/],
    ["an unknown product", { customer: "Ann", items: [line, { product: "Gold", quantity: 1 }] }, /Product not found.*Apple; Honey; Milk/],
    ["one product on two lines", { customer: "Ann", items: [line, { product: "milk", quantity: 2 }] }, /on the order twice/],
    ["a date in the future", { customer: "Ann", orderDate: "2999-01-01", items: [line] }, /in the future/],
    ["a quantity of 0", { customer: "Ann", items: [{ product: "Milk", quantity: 0 }] }, /quantity/],
    ["half a unit", { customer: "Ann", items: [{ product: "Milk", quantity: 0.5 }] }, /quantity/],
    ["no products", { customer: "Ann", items: [] }, /items/],
    ["a price chosen by the caller", { customer: "Ann", items: [{ ...line, unitPrice: 1 }] }, /unitPrice/],
    ["a company ID", { customer: "Ann", items: [line], orgId: "demo-company" }, /orgId/],
  ])("refuses %s and saves nothing", async (_name, args, message) => {
    expect(problem(await callTool(busy.token, "create_order", args))).toMatch(message);
    expect((await list(busy)).matching.orders).toBe(3);
  });

  it("undoes the whole order when a later line fails in the database", async () => {
    // Straight to createOrder, past the tool's own checks: the second line breaks a CHECK
    // rule after the order and its first line are already written.
    const order = { customer: "Ann", items: [line, { product: "Apple", quantity: 0 }] };
    await expect(forTenant(busy, (db) => createOrder(db, busy, order), "write")).rejects.toThrow(/check constraint/);
    expect((await list(busy)).matching.orders).toBe(3);
  });
});
