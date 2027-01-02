import { beforeAll, describe, expect, it } from "vitest";
import { createdOrderSchema, dashboardSchema, orderFormSchema, ordersPageSchema } from "../src/widget-data";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, seedCompany, SMALL } from "./db";
import { callTool, rawRpc, rpc } from "./mcp";

let small: SignedIn;
let empty: SignedIn;

beforeAll(async () => {
  [small, empty] = await Promise.all([newSignedInUser("small"), newSignedInUser("empty")]);
  await asOwner(async (db) => {
    await seedCompany(db, small.orgId, SMALL);
    // A second Ann, in another city, and a customer whose name is page code.
    await db.query(
      `INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Ann', 'ann2@example.test', 'Multan'), ($1, '<img src=x onerror=alert(1)>', 'trick@example.test', 'Multan')`,
      [small.orgId],
    );
  });
}, 90_000);

type Tool = { name: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } };
const LINKS = {
  list_orders: "ui://stockroom/orders-table.html",
  show_dashboard: "ui://stockroom/dashboard.html",
  open_order_form: "ui://stockroom/order-form.html",
  // Not generate_sales_report: a Claude chat never runs a tool with a widget as a task.
  get_report_status: "ui://stockroom/task-status.html",
};

describe("the widgets", () => {
  it("exactly four tools open one", async () => {
    const { tools } = (await rpc(small.token, "tools/list")).result as { tools: Tool[] };
    expect(Object.fromEntries(tools.filter((t) => t._meta?.ui?.resourceUri).map((t) => [t.name, t._meta!.ui!.resourceUri]))).toEqual(LINKS);
    // The form calls create_order and the table calls list_orders, so neither may be closed to widgets.
    for (const name of ["create_order", "list_orders"]) expect(tools.find((t) => t.name === name)!._meta?.ui?.visibility, name).toBeUndefined();
  });

  it.each(Object.values(LINKS))("%s is one page that loads nothing from outside", async (uri) => {
    const { contents } = (await rpc(small.token, "resources/read", { uri }, uri)).result as {
      contents: { uri: string; mimeType: string; text: string; _meta: { ui: { csp: object } } }[];
    };
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app", _meta: { ui: { csp: {} } } });
    const html = contents[0]!.text;
    expect(html).toContain('<div id="root">');
    // Look at the page's own tags, not at text inside its script.
    const tags = html.replace(/(<script[^>]*>)[\s\S]*?<\/script>/g, "$1");
    expect(tags).not.toMatch(/<(script|img|iframe)[^>]*\ssrc=|<link[^>]*\shref=/);
    expect(html.length).toBeLessThan(700_000);
  });

  it("no page is given out without signing in", async () => {
    const uri = LINKS.list_orders;
    expect((await rawRpc(null, "resources/read", { uri }, uri)).status).toBe(401);
  });

  it("every answer has the shape its widget expects, and text for apps without widgets", async () => {
    const order = { customer: "ben@example.test", items: [{ product: "Milk", quantity: 2 }] };
    for (const [tool, args, schema] of [
      ["list_orders", {}, ordersPageSchema],
      ["show_dashboard", { parts: [{ type: "chart", by: "month" }, { type: "key_numbers", show: ["revenue", "expected_monthly_revenue"] }] }, dashboardSchema],
      ["open_order_form", {}, orderFormSchema],
      ["create_order", order, createdOrderSchema],
    ] as const) {
      const result = await callTool(small.token, tool, args);
      expect(schema.safeParse(result.structuredContent).success, tool).toBe(true);
      expect(result.content[0]!.text.length, tool).toBeGreaterThan(40);
    }
  });
});

describe("open_order_form", () => {
  it("offers the company's customers and products, and an email only where two share a name", async () => {
    const result = await callTool(small.token, "open_order_form", {});
    expect(result.structuredContent).toMatchObject({
      currency: "PKR", moreCustomers: false, moreProducts: false, draft: { customer: null, orderDate: null, items: [] },
    });
    const { customers, products } = orderFormSchema.parse(result.structuredContent);
    expect(customers.map((c) => c.value).sort()).toEqual(["<img src=x onerror=alert(1)>", "Ben", "ann2@example.test", "ann@example.test"]);
    expect(products.map((p) => p.name)).toEqual(["Apple", "Honey", "Milk"]);
    // Each value is one that create_order accepts, also for the two Anns.
    const saved = await callTool(small.token, "create_order", { customer: "ann2@example.test", items: [{ product: "Apple", quantity: 1 }] });
    expect(saved.isError).toBeFalsy();
  });

  it("keeps what the person already said, and saves nothing", async () => {
    const orders = async () => ordersPageSchema.parse((await callTool(small.token, "list_orders", {})).structuredContent).matching.orders;
    const before = await orders();
    const draft = { customer: "Ben", orderDate: "2026-03-01", items: [{ product: "Milk", quantity: 4 }] };
    expect((await callTool(small.token, "open_order_form", draft)).structuredContent).toMatchObject({ draft });
    expect(await orders()).toBe(before);
  });

  it("says so when there is nothing to choose from", async () => {
    const result = await callTool(empty.token, "open_order_form", {});
    expect(result.content[0]!.text).toMatch(/no customers or no products yet/);
  });
});
