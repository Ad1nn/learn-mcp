import { z } from "zod";

// The shape of the data that travels from a tool to its widget. The tools use these schemas as
// their outputSchema and the widgets check what they receive against them, so the two sides
// can't drift apart. Widgets import this file, so it must never import server code: everything
// it pulls in ends up in the page the person's browser runs.

export const SUMMARY_GROUPS = ["month", "product", "customer", "city", "category"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];
export const MEASURES = ["revenue", "orders", "units"] as const;

export const ordersPageSchema = z.object({
  currency: z.string(),
  matching: z.object({ orders: z.number().int(), revenue: z.number() }).describe("Everything the filters match, on all pages."),
  orders: z.array(
    z.object({
      orderNumber: z.string(), orderDate: z.string(), customer: z.string(), city: z.string(),
      products: z.number().int(), total: z.number(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type OrdersPage = z.infer<typeof ordersPageSchema>;

// ------------------------------------------------------------- the dashboard
//
// The approved parts. The model names parts from this list and the server fills them with data.
// widgets/dashboard/main.tsx has one React component for each, and can draw nothing else.

export const KEY_NUMBERS = ["revenue", "orders", "units", "average_order_value", "expected_monthly_revenue"] as const;
export const TABLES = ["products_not_sold", "repeat_customers", "largest_orders", "my_open_work"] as const;
export const MAX_PARTS = 5;

const keyNumbersSchema = z.object({
  type: z.literal("key_numbers"),
  numbers: z.array(z.object({
    name: z.enum(KEY_NUMBERS),
    value: z.number().nullable().describe("null: it can't be worked out. note says why."),
    before: z.number().nullable().describe("The same number in the period it is compared with."),
    note: z.string().nullable(),
  })),
});
const chartSchema = z.object({
  type: z.literal("chart"),
  by: z.enum(SUMMARY_GROUPS),
  measure: z.enum(MEASURES),
  rows: z.array(z.object({ label: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() })),
  truncated: z.boolean(),
});
const tableSchema = z.object({
  type: z.literal("table"),
  show: z.enum(TABLES),
  columns: z.array(z.object({ key: z.string(), label: z.string(), kind: z.enum(["text", "short", "number", "money"]) })),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  truncated: z.boolean(),
});
const periodSchema = z.object({ from: z.string().nullable(), to: z.string().nullable() });
export const dashboardSchema = z.object({
  currency: z.string(),
  period: periodSchema,
  comparedWith: periodSchema.nullable(),
  total: z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number() }).describe("All sales of the period, also those no part shows."),
  parts: z.array(z.discriminatedUnion("type", [keyNumbersSchema, chartSchema, tableSchema])),
});
export type DashboardData = z.infer<typeof dashboardSchema>;
export type DashboardPart = DashboardData["parts"][number];
export type KeyNumbersPart = z.infer<typeof keyNumbersSchema>;
export type ChartPart = z.infer<typeof chartSchema>;
export type TablePart = z.infer<typeof tableSchema>;

export const createdOrderSchema = z.object({
  orderNumber: z.string(),
  orderDate: z.string(),
  customer: z.string(),
  currency: z.string(),
  total: z.number(),
  items: z.array(z.object({ product: z.string(), quantity: z.number().int(), unitPrice: z.number(), amount: z.number() })),
});
export type CreatedOrderData = z.infer<typeof createdOrderSchema>;

// What the order form needs to draw itself. draft is what the person already said in the chat,
// not checked yet: create_order checks every name when the form is saved.
export const orderFormSchema = z.object({
  currency: z.string(),
  customers: z.array(z.object({ value: z.string().describe("What to send as the customer: the name, or the email if two share a name."), label: z.string() })),
  products: z.array(z.object({ name: z.string(), price: z.number() })),
  moreCustomers: z.boolean(),
  moreProducts: z.boolean(),
  draft: z.object({
    customer: z.string().nullable(),
    orderDate: z.string().nullable(),
    items: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
  }),
});
export type OrderFormData = z.infer<typeof orderFormSchema>;

// create_order's answer when the connection dropped at the very end. The form looks for exactly
// this text: it must then ask the person to check, and not offer a plain "try again".
export const ORDER_MAY_BE_SAVED =
  "The order may not have been saved. Before trying again, use list_orders to check whether it is there, so it isn't recorded twice.";

// ------------------------------------------------------------- sales reports

export const REPORT_STATUSES = [
  "running", "waiting_for_confirmation", "waiting_for_approval", "published", "refused", "expired", "failed", "cancelled",
] as const;

const numbersSchema = z.object({ orders: z.number(), units: z.number(), revenue: z.number() });
const namedSchema = numbersSchema.extend({ name: z.string() });
export const salesReportSchema = z.object({
  total: numbersSchema,
  months: z.array(numbersSchema.extend({ month: z.string() })),
  topProducts: z.array(namedSchema),
  productsSold: z.number(),
  topCustomers: z.array(namedSchema),
  customersWithOrders: z.number(),
});
export type SalesReport = z.infer<typeof salesReportSchema>;

export const reportStatusSchema = z.object({
  runId: z.string(),
  from: z.string().describe("The first month, such as 2026-01"),
  to: z.string().describe("The last month, included"),
  status: z.enum(REPORT_STATUSES),
  step: z.string().describe("What the run is doing now, or was doing when it ended"),
  progress: z.object({ done: z.number(), total: z.number().nullable() }).describe("Finished steps of building the report. total is null until the orders are counted."),
  reason: z.string().nullable(),
  startedByYou: z.boolean(),
  startedAt: z.string(),
  publishedAt: z.string().nullable(),
  currency: z.string(),
  report: salesReportSchema.nullable(),
});
export type ReportStatus = z.infer<typeof reportStatusSchema>;

// What get_report_status answers, and the TaskStatus widget shows.
export const reportViewSchema = reportStatusSchema.extend({
  waitingForApproval: z.array(z.object({ runId: z.string(), from: z.string(), to: z.string(), startedByYou: z.boolean() })).describe("Reports this admin can approve now"),
});
export type ReportView = z.infer<typeof reportViewSchema>;

// "2026" for a calendar year, "2026-03" for one month, or else "2025-07 to 2026-12".
export function periodName({ from, to }: { from: string; to: string }): string {
  if (from === to) return from;
  const year = from.slice(0, 4);
  return from === `${year}-01` && to === `${year}-12` ? year : `${from} to ${to}`;
}

// What a tool that asks first answers in an app without forms (src/confirm.ts).
export const confirmationSchema = z.object({ confirmation: z.object({ summary: z.string(), token: z.string() }) });
