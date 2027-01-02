import type { Client } from "pg";
import { readImport } from "./imports";
import { withRealState } from "./report-runs";
import { readReport } from "./reports";
import { answerQuestion, estimateMonth, salesTotal, summarizeSales, type SummaryNumbers } from "./sales";
import type { TenantContext } from "./tenant";
import type { Draft } from "./user-state";
import { periodName, type DashboardData, type DashboardPart, type KeyNumbersPart, type KEY_NUMBERS, type MEASURES, type SummaryGroup, type TablePart, type TABLES } from "./widget-data";

// Fills the parts the model asked for. The model decides WHICH parts and WHICH period. Every
// number, name and label comes from here, read for the signed-in user's company only.

export type Period = { from?: string; to?: string };
export type PartRequest =
  | { type: "key_numbers"; show: (typeof KEY_NUMBERS)[number][] }
  | { type: "chart"; by: SummaryGroup; measure: (typeof MEASURES)[number]; limit: number }
  | { type: "table"; show: (typeof TABLES)[number]; limit: number };

const asPeriod = ({ from, to }: Period) => ({ from: from ?? null, to: to ?? null });
const average = ({ orders, revenue }: SummaryNumbers) => (orders === 0 ? null : Math.round((revenue / orders) * 100) / 100);

async function keyNumbers(db: Client, orgId: string, show: (typeof KEY_NUMBERS)[number][], now: SummaryNumbers, before: SummaryNumbers | null): Promise<KeyNumbersPart> {
  const numbers: KeyNumbersPart["numbers"] = [];
  for (const name of new Set(show)) {
    if (name === "expected_monthly_revenue") {
      const { value, from, to } = await estimateMonth(db, orgId);
      numbers.push({
        name, value, before: null,
        note: value === null
          ? `No estimate: it needs sales since ${from}.`
          : `An estimate, not a promise: the average of the last three complete months (${from} to ${to}).`,
      });
    } else if (name === "average_order_value") {
      const value = average(now);
      numbers.push({ name, value, before: before && average(before), note: value === null ? "No orders in this period." : null });
    } else {
      numbers.push({ name, value: now[name], before: before && before[name], note: null });
    }
  }
  return { type: "key_numbers", numbers };
}

const COLUMNS: Record<(typeof TABLES)[number], TablePart["columns"]> = {
  products_not_sold: [
    { key: "product", label: "Product", kind: "text" }, { key: "last_sold", label: "Last sold", kind: "short" }, { key: "list_price", label: "Price today", kind: "money" },
  ],
  repeat_customers: [
    { key: "customer", label: "Customer", kind: "text" }, { key: "orders", label: "Orders", kind: "number" }, { key: "revenue", label: "Revenue", kind: "money" },
  ],
  largest_orders: [
    { key: "order_number", label: "Order", kind: "short" }, { key: "order_date", label: "Date", kind: "short" },
    { key: "customer", label: "Customer", kind: "text" }, { key: "revenue", label: "Total", kind: "money" },
  ],
  my_open_work: [{ key: "what", label: "What", kind: "text" }, { key: "state", label: "State", kind: "text" }, { key: "details", label: "Details", kind: "text" }],
};

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// What this person has going on, from three places: the draft order in their Durable Object, their
// latest import from the queue, and their latest report from the Workflow.
async function openWork(db: Client, ctx: TenantContext, draft: Draft | null): Promise<TablePart["rows"]> {
  const rows: TablePart["rows"] = [];
  if (draft) {
    rows.push({
      what: "Draft order", state: draft.submitting ? "Being submitted" : "Not submitted yet",
      details: `${draft.customer?.name ?? "No customer yet"}, ${many(draft.items.length, "product")}`,
    });
  }
  const imported = await readImport(db, ctx);
  if (imported) {
    const { status, rowsDone, rowsFailed, rowsWaiting } = imported;
    rows.push({ what: "Latest import", state: status[0]!.toUpperCase() + status.slice(1), details: `${many(rowsDone, "row")} saved, ${rowsFailed} failed, ${rowsWaiting} waiting` });
  }
  const report = await readReport(db, ctx);
  if (report) {
    const { status } = await withRealState(report);
    const state = status.replaceAll("_", " ");
    rows.push({ what: "Latest report", state: state[0]!.toUpperCase() + state.slice(1), details: periodName(report) });
  }
  return rows;
}

// draft is read by the caller, because it isn't in the database.
export async function buildDashboard(
  db: Client, ctx: TenantContext, requests: PartRequest[], period: Period, compareWith: Period | null, draft: Draft | null,
): Promise<Omit<DashboardData, "currency">> {
  const { orgId } = ctx;
  const { from, to } = period;
  const total = await salesTotal(db, orgId, from, to);
  const before = compareWith && (await salesTotal(db, orgId, compareWith.from, compareWith.to));
  const parts: DashboardPart[] = [];
  // One after the other: they share one transaction on one connection.
  for (const part of requests) {
    if (part.type === "key_numbers") {
      parts.push(await keyNumbers(db, orgId, part.show, total, before));
    } else if (part.type === "chart") {
      parts.push({ type: "chart", by: part.by, measure: part.measure, ...(await summarizeSales(db, orgId, part.by, from, to, part.limit)) });
    } else {
      const { rows, truncated } = part.show === "my_open_work"
        ? { rows: await openWork(db, ctx, draft), truncated: false }
        : await answerQuestion(db, orgId, part.show, from, to, part.limit);
      parts.push({ type: "table", show: part.show, columns: COLUMNS[part.show], rows, truncated });
    }
  }
  return { period: asPeriod(period), comparedWith: compareWith && asPeriod(compareWith), total, parts };
}
