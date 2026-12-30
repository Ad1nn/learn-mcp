import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { userState, WRITE_LIMIT, type Draft } from "../src/user-state";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, seedCompany, SMALL } from "./db";
import { callTool, rpc, type ToolResult } from "./mcp";

// The draft tools and the rate limit through the real MCP endpoint, with real orders in Neon.

let ann: SignedIn;
let busy: SignedIn;

beforeAll(async () => {
  [ann, busy] = await Promise.all([newSignedInUser("ann"), newSignedInUser("busy")]);
  await asOwner(async (db) => {
    await seedCompany(db, ann.orgId, SMALL);
    await seedCompany(db, busy.orgId, SMALL);
  });
}, 180_000);

const ok = (result: ToolResult) => {
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent!;
};
const problem = (result: ToolResult) => {
  expect(result.isError).toBe(true);
  return result.content[0]!.text;
};
const add = (args: Record<string, unknown>) => callTool(ann.token, "add_to_draft", args);
const submit = () => callTool(ann.token, "submit_draft", {});
const draftOrders = async (who: SignedIn) =>
  (await asOwner((db) => db.query("SELECT order_number, created_by FROM orders WHERE org_id = $1 AND draft_id IS NOT NULL ORDER BY order_id", [who.orgId]))).rows;
const milk = { product: "Milk", quantity: 1 };

describe("a draft order over several messages", () => {
  it("is built, shown, submitted and emptied", async () => {
    ok(await add({ customer: "ann", items: [{ product: "apple", quantity: 3 }] }));
    ok(await add({ items: [{ product: "Honey", quantity: 1 }], orderDate: "2026-03-01" }));
    ok(await add({ items: [{ product: "APPLE", quantity: 2 }] }));
    expect(ok(await callTool(ann.token, "view_draft", {}))).toEqual({
      empty: false, customer: "Ann", orderDate: "2026-03-01", currency: "PKR", total: 150, beingSubmitted: false,
      items: [{ product: "Apple", quantity: 5, unitPrice: 12, amount: 60 }, { product: "Honey", quantity: 1, unitPrice: 90, amount: 90 }],
    });
    // Nothing is in Neon until it is submitted.
    expect(await draftOrders(ann)).toEqual([]);

    expect(ok(await submit())).toMatchObject({ orderNumber: "SO-1001", orderDate: "2026-03-01", customer: "Ann", total: 150, alreadyRecorded: false });
    expect(await draftOrders(ann)).toEqual([{ order_number: "SO-1001", created_by: ann.userId }]);
    expect(ok(await callTool(ann.token, "view_draft", {}))).toMatchObject({ empty: true, items: [] });
    expect(problem(await submit())).toMatch(/no draft to submit/);
  });

  it("refuses unknown names and future dates at once, and leaves the draft as it was", async () => {
    ok(await add({ customer: "Ben", items: [milk] }));
    expect(problem(await add({ items: [milk, { product: "Gold", quantity: 1 }] }))).toMatch(/Product not found.*Apple; Honey; Milk/);
    expect(problem(await add({ customer: "Nobody" }))).toMatch(/Customer not found/);
    expect(problem(await add({ orderDate: "2999-01-01" }))).toMatch(/in the future/);
    expect(problem(await add({}))).toMatch(/at least one product/);
    expect(ok(await callTool(ann.token, "view_draft", {}))).toMatchObject({ customer: "Ben", orderDate: null, items: [{ product: "Milk", quantity: 1 }] });
    expect(ok(await callTool(ann.token, "clear_draft", {}))).toEqual({ cleared: true });
    expect(ok(await callTool(ann.token, "clear_draft", {}))).toEqual({ cleared: false });
  });
});

describe("one draft never becomes two orders", () => {
  it("a retry after the draft wasn't emptied finds the first order", async () => {
    const before = (await draftOrders(ann)).length;
    ok(await add({ customer: "Ben", items: [milk] }));
    const state = userState(ann);
    const draft = (await state.getDraft())!;
    const first = ok(await submit());
    // Put the draft back, locked: what is left when the connection drops after the order was saved.
    await runInDurableObject(state, (_object, { storage }) => storage.kv.put("draft", { ...draft, submitting: true } satisfies Draft));
    expect(problem(await add({ items: [milk] }))).toMatch(/being submitted/);

    expect(ok(await submit())).toEqual({ ...first, alreadyRecorded: true });
    expect(await draftOrders(ann)).toHaveLength(before + 1);
    expect(await state.getDraft()).toBeNull();
  });

  it("two submits at the same moment record one order", async () => {
    const before = (await draftOrders(ann)).length;
    ok(await add({ customer: "Ben", items: [milk] }));
    const results = await Promise.all([submit(), submit()]);
    // The slower one gets the same order back, or finds the draft already gone.
    expect(results.filter((r) => r.structuredContent?.alreadyRecorded === false)).toHaveLength(1);
    expect(await draftOrders(ann)).toHaveLength(before + 1);
  });
});

describe("the rate limit", () => {
  const fill = () =>
    runInDurableObject(userState(busy), (_object, { storage }) => storage.kv.put("writes", Array.from({ length: WRITE_LIMIT }, () => Date.now())));
  const CALLS: Record<string, Record<string, unknown>> = {
    create_order: { customer: "Ann", items: [milk] },
    add_to_draft: { customer: "Ann", items: [milk] },
    clear_draft: {},
    submit_draft: {},
    bulk_import_orders: { csv: "order_date,customer,product,quantity,unit_price\n2026-01-05,Ann,Milk,1,50" },
    start_sales_report: { year: 2026 },
    generate_sales_report: { from: "2026-01", to: "2026-12" },
    approve_report: { runId: "33333333-3333-4333-8333-333333333333" },
    update_company_settings: { currency: "EUR" },
    update_company_playbook: { monthlySalesTarget: 5 },
    invite_member: { email: "friend@example.com" },
    remove_member: { email: "friend@example.com" },
    add_policy_document: { document: "hours.md", title: "Hours", content: "1. We open at nine." },
  };

  it("stops every tool that writes, says when to try again, and saves nothing", async () => {
    const { tools } = (await rpc(busy.token, "tools/list")).result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    // A new write tool that isn't listed above fails here, so none can be forgotten.
    expect(tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name).sort()).toEqual(Object.keys(CALLS).sort());
    // Something real to approve and someone real to remove, or these two would stop before the limit.
    const runId = CALLS.approve_report!.runId;
    await asOwner((db) => db.query(
      `INSERT INTO sales_reports (org_id, run_id, first_month, last_month, currency, started_by, status, report)
       VALUES ($1, $2, '2026-01-01', '2026-12-01', 'PKR', $3, 'waiting_for_approval', '{"total":{"orders":0,"units":0,"revenue":0}}')`,
      [busy.orgId, runId, busy.userId]));
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), busy.orgId, ann.userId, new Date().toISOString()).run();
    CALLS.remove_member = { email: ann.email };
    for (const [tool, args] of Object.entries(CALLS)) {
      await fill();
      expect(problem(await callTool(busy.token, tool, args)), tool).toMatch(/Rate limit reached.*Try again in \d+ second/);
    }
    expect(ok(await callTool(busy.token, "list_orders", {}))).toMatchObject({ matching: { orders: 3 } });
    expect(ok(await callTool(busy.token, "get_company_settings", {}))).toMatchObject({ currency: "PKR" });
  });

  it("counts per person: reading still works, and so does everyone else", async () => {
    await fill();
    ok(await callTool(busy.token, "view_draft", {}));
    ok(await callTool(ann.token, "clear_draft", {}));
  });

  it("holds when the calls arrive together", async () => {
    await runInDurableObject(userState(busy), (_object, { storage }) => storage.kv.delete("writes"));
    const results = await Promise.all(Array.from({ length: WRITE_LIMIT + 5 }, () => callTool(busy.token, "clear_draft", {})));
    expect(results.filter((r) => r.isError)).toHaveLength(5);
  });
});
