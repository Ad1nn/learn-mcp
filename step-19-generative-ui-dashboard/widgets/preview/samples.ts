import type { CallToolResult } from "@modelcontextprotocol/client";
import { ORDER_MAY_BE_SAVED, type CreatedOrderData, type OrderFormData, type OrdersPage, type DashboardData, type DashboardPart, type ReportView } from "../../src/widget-data";

// Made-up data for every state a widget can be in.
type Case = { args: Record<string, unknown>; result: CallToolResult | null };
const answer = (structuredContent: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text: "(text for the model)" }], structuredContent });
const refuse = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

const TRICK = `<img src=x onerror="document.body.innerHTML='HACKED'">`;
const customers = ["Karachi Foods", "Lahore Mart", TRICK, "Quetta General Store and Wholesale Company"];
const page = (start: number, nextCursor: string | null): OrdersPage => ({
  currency: "PKR",
  matching: { orders: 40, revenue: 512_345.5 },
  orders: Array.from({ length: 20 }, (_, i) => ({
    orderNumber: `SO-${start - i}`, orderDate: `2026-11-${String(28 - i).padStart(2, "0")}`, customer: customers[i % 4]!, city: "Karachi", products: 1 + (i % 3), total: 1250.5 * (i + 1),
  })),
  nextCursor,
});
const first = page(1040, "next");

const months = ["2026-01", "2026-02", "2026-03", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"];
const rows = (labels: string[]) => labels.map((label, i) => ({ label, orders: 4 + i, units: 30 + ((i * 37) % 90), revenue: 40_000 + ((i * 53_417) % 160_000) }));
const total = { orders: 107, units: 940, revenue: 1_250_010 };
const all = { from: null, to: null };
const screen = (parts: DashboardPart[], more: Partial<DashboardData> = {}) => answer({ currency: "PKR", period: all, comparedWith: null, total, parts, ...more } satisfies DashboardData);
const chart = (by: "month" | "product" | "customer", labels: string[], truncated = false): DashboardPart => ({ type: "chart", by, measure: "revenue", rows: rows(labels), truncated });
const quarter: DashboardPart = { type: "key_numbers", numbers: [
  { name: "revenue", value: 253_410, before: 221_900.5, note: null }, { name: "orders", value: 22, before: 25, note: null }, { name: "average_order_value", value: 11_518.64, before: 8_876.02, note: null },
] };
const estimate = (value: number | null, note: string): DashboardPart => ({ type: "key_numbers", numbers: [{ name: "expected_monthly_revenue", value, before: null, note }] });

const form: OrderFormData = {
  currency: "PKR",
  customers: customers.map((name) => ({ value: name, label: `${name}, Karachi` })),
  products: [{ name: "Black Tea 950g", price: 1450 }, { name: "Honey 500g", price: 899.99 }],
  moreCustomers: false, moreProducts: false,
  draft: { customer: "karachi foods", orderDate: null, items: [{ product: "Black Tea 950g", quantity: 2 }, { product: "Honey 500g", quantity: 3 }] },
};
const saved: CreatedOrderData = {
  orderNumber: "SO-1041", orderDate: "2026-12-24", customer: "Karachi Foods", currency: "PKR", total: 5599.97,
  items: [{ product: "Black Tea 950g", quantity: 2, unitPrice: 1450, amount: 2900 }, { product: "Honey 500g", quantity: 3, unitPrice: 899.99, amount: 2699.97 }],
};

const report = (status: ReportView["status"], more: Partial<ReportView> = {}): ReportView => ({
  runId: "5b0d8a52-7c1e-4a63-9a55-0f8b8a1f2d10", from: "2025-07", to: "2026-12", status, step: "Reading orders, page 2", progress: { done: 2, total: 5 }, reason: null,
  startedByYou: true, startedAt: "2026-12-29T08:00:00.000Z", publishedAt: null, currency: "PKR", report: null, waitingForApproval: [], ...more,
});
const numbers: ReportView["report"] = {
  total: { orders: 107, units: 1435, revenue: 1_250_010 },
  months: months.slice(0, 11).map((month, i) => ({ month, orders: 5 + i, units: 40 + i, revenue: 90_000 + i * 4_321.5 })),
  topProducts: ["Black Tea 950g", TRICK, "Honey 500g"].map((name, i) => ({ name, orders: 30 - i, units: 200 - i, revenue: 300_000 - i * 50_000 })), productsSold: 14,
  topCustomers: ["Ann", "Ann", "Quetta General Store and Wholesale Company"].map((name, i) => ({ name, orders: 20 - i, units: 90, revenue: 200_000 - i * 9_000 })), customersWithOrders: 9,
};

export const CASES: Record<string, Record<string, Case>> = {
  "orders-table": {
    normal: { args: { from: "2026-11-01", limit: 20 }, result: answer(first) },
    "more-fails": { args: {}, result: answer(first) },
    empty: { args: {}, result: answer({ ...first, matching: { orders: 0, revenue: 0 }, orders: [], nextCursor: null }) },
    error: { args: {}, result: refuse("The sales database could not answer just now. Try again in a few seconds.") },
    "no-data": { args: {}, result: { content: [{ type: "text", text: "text only" }] } },
    waiting: { args: {}, result: null },
  },
  dashboard: {
    quarter: { args: {}, result: screen([quarter, chart("month", ["2026-10", "2026-11", "2026-12"])], { period: { from: "2026-10-01", to: "2026-12-31" }, comparedWith: { from: "2026-07-01", to: "2026-09-30" } }) },
    month: { args: {}, result: screen([chart("month", months)]) },
    "best-sellers": { args: {}, result: screen([chart("product", ["Black Tea 950g", "Honey 500g", TRICK, "Milk"], true)]) },
    forecast: { args: {}, result: screen([estimate(84_470, "An estimate, not a promise: the average of the last three complete months (2026-10 to 2026-12)."), chart("month", months)]) },
    "no-forecast": { args: {}, result: screen([estimate(null, "No estimate: it needs sales since 2026-10.")]) },
    "open-work": { args: {}, result: screen([{ type: "table", show: "my_open_work", truncated: false, columns: [{ key: "what", label: "What", kind: "text" }, { key: "state", label: "State", kind: "text" }, { key: "details", label: "Details", kind: "text" }], rows: [{ what: "Draft order", state: "Not submitted yet", details: TRICK }, { what: "Latest import", state: "Finished", details: "48 rows saved, 2 failed, 0 waiting" }] }]) },
    "not-sold": { args: {}, result: screen([{ type: "table", show: "products_not_sold", truncated: true, columns: [{ key: "product", label: "Product", kind: "text" }, { key: "last_sold", label: "Last sold", kind: "text" }, { key: "list_price", label: "Price today", kind: "money" }], rows: [{ product: "Honey 500g", last_sold: null, list_price: 899.99 }, { product: TRICK, last_sold: "2026-10-04", list_price: 50 }] }]) },
    empty: { args: {}, result: screen([{ type: "key_numbers", numbers: [{ name: "revenue", value: 0, before: null, note: null }, { name: "average_order_value", value: null, before: null, note: "No orders in this period." }] }, chart("month", []), { type: "table", show: "largest_orders", columns: [], rows: [], truncated: false }]) },
    // A part the page has no component for: nothing of it may be drawn.
    "unknown-part": { args: {}, result: answer({ currency: "PKR", period: all, comparedWith: null, total, parts: [{ type: "html", code: TRICK }] }) },
  },
  "task-status": {
    running: { args: {}, result: answer(report("running")) },
    counting: { args: {}, result: answer(report("running", { step: "Starting", progress: { done: 0, total: null } })) },
    question: { args: {}, result: answer(report("waiting_for_confirmation", { step: "Waiting for your answer", progress: { done: 1, total: 3 } })) },
    ready: { args: {}, result: answer(report("waiting_for_approval", { report: numbers })) },
    cancelled: { args: {}, result: answer(report("cancelled", { reason: "Cancelled by the person who started it" })) },
    failed: { args: {}, result: answer(report("failed", { reason: "This step failed on every try. Nothing was published." })) },
    "status-fails": { args: {}, result: answer(report("running")) },
  },
  "order-form": {
    filled: { args: {}, result: answer(form) },
    blank: { args: {}, result: answer({ ...form, draft: { customer: null, orderDate: null, items: [] } }) },
    confirm: { args: {}, result: answer(form) },
    refused: { args: {}, result: answer(form) },
    unsure: { args: {}, result: answer(form) },
    "no-answer": { args: {}, result: answer(form) },
  },
};

export function answerTool(name: string, tool: string, confirmed = false): CallToolResult {
  if (tool === "list_orders") return name === "more-fails" ? refuse("The sales database could not answer just now.") : answer(page(1020, null));
  if (name === "status-fails") return refuse("The server could not answer just now. Try again in a few seconds.");
  if (tool === "get_report_status") return answer(name === "running" ? report("waiting_for_approval", { report: numbers }) : report("running", { step: "Reading orders, page 1", progress: { done: 1, total: 3 } }));
  if (name === "confirm" && !confirmed) {
    return { ...refuse("NOT DONE YET"), structuredContent: { confirmation: { summary: "Record this order? It can't be changed or deleted afterwards.\nCustomer: <b>Lahore Traders</b>. Date: 2026-12-30.\n- Honey 500g: 2 x 50 = 100\nTotal: PKR 100", token: "sample" } } };
  }
  if (name === "refused") return refuse("The order date is in the future.");
  if (name === "unsure") return refuse(ORDER_MAY_BE_SAVED);
  if (name === "no-answer") throw new Error("connection lost");
  return answer(saved);
}
