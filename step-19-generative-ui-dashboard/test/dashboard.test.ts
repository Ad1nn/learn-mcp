import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { estimateMonth } from "../src/sales";
import { dashboardSchema, type DashboardData } from "../src/widget-data";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, seedCompany, SMALL } from "./db";
import { callTool } from "./mcp";

// small has the three orders in test/db.ts: 200 in January 2026, and 60 and 50 in February.
let small: SignedIn;
let empty: SignedIn;
beforeAll(async () => {
  [small, empty] = await Promise.all([newSignedInUser("small"), newSignedInUser("empty")]);
  await asOwner((db) => seedCompany(db, small.orgId, SMALL));
}, 90_000);

async function screen(user: SignedIn, parts: object[], more: object = {}): Promise<DashboardData> {
  const result = await callTool(user.token, "show_dashboard", { parts, ...more });
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return dashboardSchema.parse(result.structuredContent);
}
const refused = async (args: Record<string, unknown>) => expect((await callTool(small.token, "show_dashboard", args)).isError).toBe(true);

describe.concurrent("the numbers, worked out by hand", () => {
  const total = { orders: 3, units: 18, revenue: 310 };
  it.each([
    ["month", [{ label: "2026-01", orders: 1, units: 12, revenue: 200 }, { label: "2026-02", orders: 2, units: 6, revenue: 110 }]],
    ["product", [{ label: "Apple", orders: 2, units: 15, revenue: 160 }, { label: "Milk", orders: 2, units: 3, revenue: 150 }]],
    ["customer", [{ label: "Ann", orders: 2, units: 17, revenue: 260 }, { label: "Ben", orders: 1, units: 1, revenue: 50 }]],
    ["city", [{ label: "Lahore", orders: 2, units: 17, revenue: 260 }, { label: "Quetta", orders: 1, units: 1, revenue: 50 }]],
    ["category", [{ label: "Fruit", orders: 2, units: 15, revenue: 160 }, { label: "Dairy", orders: 2, units: 3, revenue: 150 }]],
  ])("a chart by %s", async (by, rows) => {
    expect(await screen(small, [{ type: "chart", by }])).toMatchObject({ total, parts: [{ type: "chart", by, measure: "revenue", rows, truncated: false }] });
  });

  it("key numbers, next to those of an earlier period", async () => {
    const shown = await screen(small, [{ type: "key_numbers", show: ["revenue", "orders", "units", "average_order_value"] }], {
      from: "2026-02-01", to: "2026-02-28", compareWith: { from: "2026-01-01", to: "2026-01-31" },
    });
    expect(shown.parts[0]).toMatchObject({ numbers: [
      { name: "revenue", value: 110, before: 200 }, { name: "orders", value: 2, before: 1 }, { name: "units", value: 6, before: 12 },
      { name: "average_order_value", value: 55, before: 200 },
    ] });
    expect(shown.comparedWith).toEqual({ from: "2026-01-01", to: "2026-01-31" });
  });

  it.each([
    ["products_not_sold", { product: "Honey" }], ["repeat_customers", { customer: "Ann", orders: 2, revenue: 260 }],
    ["largest_orders", { order_number: "B-1", customer: "Ann", revenue: 200 }],
  ])("the table %s, with a column for each value it shows", async (show, first) => {
    const part = (await screen(small, [{ type: "table", show }])).parts[0]!;
    if (part.type !== "table") throw new Error("not a table");
    expect(part.rows[0]).toMatchObject(first);
    for (const { key } of part.columns) expect(part.rows[0], show).toHaveProperty(key);
  });

  it("a limit keeps the newest months, and the total still covers all", async () => {
    const shown = await screen(small, [{ type: "chart", by: "month", limit: 1 }]);
    expect(shown).toMatchObject({ total, parts: [{ rows: [{ label: "2026-02" }], truncated: true }] });
  });
});

describe.concurrent("the estimate", () => {
  const on = (user: SignedIn, today: string) => forTenant(user, (db) => estimateMonth(db, user.orgId, today));
  it("is the average of the last three complete months, and a month without sales counts as zero", async () => {
    // January 200, February 110, March nothing.
    expect(await on(small, "2026-04-30")).toEqual({ value: 103.33, from: "2026-01", to: "2026-03" });
  });
  it("leaves out the month that isn't over", async () => {
    expect(await on(small, "2026-05-01")).toEqual({ value: 36.67, from: "2026-02", to: "2026-04" });
  });
  it("is missing when the company's sales don't go back three months", async () => {
    expect(await on(small, "2026-03-15")).toMatchObject({ value: null, from: "2025-12" });
    expect(await on(empty, "2026-04-30")).toMatchObject({ value: null });
  });
  it("says on the screen that it is an estimate, or why there is none", async () => {
    const note = async (user: SignedIn) => {
      const part = (await screen(user, [{ type: "key_numbers", show: ["expected_monthly_revenue"] }])).parts[0]!;
      return part.type === "key_numbers" ? part.numbers[0]!.note : "";
    };
    expect(await note(small)).toMatch(/estimate, not a promise/);
    expect(await note(empty)).toMatch(/No estimate/);
  });
});

describe("the user's own open work", () => {
  const open = async (user: SignedIn) => {
    const part = (await screen(user, [{ type: "table", show: "my_open_work" }])).parts[0]!;
    return part.type === "table" ? part.rows : [];
  };
  it("is empty for somebody with nothing going on, and shows a draft order", async () => {
    expect(await open(small)).toEqual([]);
    await callTool(small.token, "add_to_draft", { customer: "Ann", items: [{ product: "Milk", quantity: 2 }] });
    expect(await open(small)).toEqual([{ what: "Draft order", state: "Not submitted yet", details: "Ann, 1 product" }]);
    // The draft belongs to one person in one company.
    expect(await open(empty)).toEqual([]);
  });
});

describe("what the model can't do", () => {
  const chart = { type: "chart", by: "month" };
  it.each([
    ["a part that isn't approved", { parts: [{ type: "html", code: "<b>hi</b>" }] }],
    ["a number of its own", { parts: [{ type: "key_numbers", show: ["revenue"], value: 999 }] }],
    ["a title or text of its own", { parts: [chart], title: "Great year!" }],
    ["a grouping that doesn't exist", { parts: [{ type: "chart", by: "salary" }] }],
    ["an empty screen", { parts: [] }],
    ["more than five parts", { parts: Array(6).fill(chart) }],
    ["a period that ends before it starts", { parts: [chart], from: "2026-03-01", to: "2026-01-01" }],
    ["a comparison without key numbers", { parts: [chart], compareWith: { from: "2026-01-01", to: "2026-01-31" } }],
  ])("is refused: %s", async (_name, args) => refused(args));
});

it("a company without sales gets a screen that says so", async () => {
  const result = await callTool(empty.token, "show_dashboard", { parts: [{ type: "key_numbers", show: ["revenue", "average_order_value"] }, { type: "chart", by: "month" }] });
  expect(result.structuredContent).toMatchObject({ total: { orders: 0 }, parts: [{ numbers: [{ value: 0 }, { value: null }] }, { rows: [] }] });
  expect(result.content[0]!.text).toMatch(/no sales in this period/);
});
