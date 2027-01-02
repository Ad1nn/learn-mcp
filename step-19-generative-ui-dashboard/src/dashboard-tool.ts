import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { buildDashboard } from "./dashboard";
import { forTenant } from "./db";
import { logProblem } from "./observe";
import { getSettings } from "./settings";
import { toolError, type TenantContext } from "./tenant";
import { oneLine, UNTRUSTED } from "./untrusted";
import { userState } from "./user-state";
import { dashboardSchema, KEY_NUMBERS, MAX_PARTS, MEASURES, SUMMARY_GROUPS, TABLES, type DashboardData, type DashboardPart } from "./widget-data";
import { DASHBOARD_URI } from "./widgets";

const limit = z.number().int().min(1).max(50).default(12).describe("The most rows, 1 to 50.");

// The catalog, as the model sees it. Each description says what the part is good for, because that
// is all the model has to choose by. There is no field for a number, a text or any page code.
const part = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("key_numbers"),
    show: z.array(z.enum(KEY_NUMBERS)).min(1).max(4).describe(
      "The figures, most important first. average_order_value is revenue per order. expected_monthly_revenue is the server's estimate for a coming " +
      "month, for 'what can we expect' or a forecast; it always uses the last three complete months, whatever the dates.",
    ),
  }).describe("One to four big figures side by side. For 'how did we do', one headline figure, a forecast, or comparing two periods (with compareWith)."),
  z.strictObject({
    type: z.literal("chart"),
    by: z.enum(SUMMARY_GROUPS).describe("month for a development over time, the others for a ranking, highest revenue first."),
    measure: z.enum(MEASURES).default("revenue").describe("What the bars show first. The user can switch."),
    limit,
  }).describe("A bar chart. For trends, best sellers, top customers, and which cities or categories bring in the most."),
  z.strictObject({
    type: z.literal("table"),
    show: z.enum(TABLES).describe(
      "products_not_sold: no sale in the period. repeat_customers: more than one order. largest_orders: by value. " +
      "my_open_work: the user's own draft order, latest import and latest report, for 'what am I in the middle of'; the dates don't matter to it.",
    ),
    limit,
  }).describe("A list with exact details."),
]);

const day = z.iso.date();
const TRY_AGAIN = "The dashboard could not be built just now. Try again in a few seconds.";

function periodText({ from, to }: DashboardData["period"]): string {
  return from || to ? `from ${from ?? "the first order"} to ${to ?? "the latest order"}` : "all dates";
}

function partText(part: DashboardPart): string {
  const lines = (rows: Record<string, string | number | null>[]) =>
    rows.map((row) => "- " + Object.entries(row).map(([key, value]) => `${key}: ${oneLine(String(value ?? "none"))}`).join(", ")).join("\n") || "- nothing found";
  const more = "truncated" in part && part.truncated ? "\nThere are more rows than shown." : "";
  if (part.type === "key_numbers") {
    return "Key numbers:\n" + part.numbers.map((n) => `- ${n.name}: ${n.value ?? "unknown"}${n.before === null ? "" : `, before: ${n.before}`}${n.note ? ` (${n.note})` : ""}`).join("\n");
  }
  if (part.type === "chart") return `Chart by ${part.by}:\n${lines(part.rows)}${more}`;
  return `Table ${part.show}:\n${lines(part.rows)}${more}`;
}

// The intent-driven dashboard. The model answers a manager's question by naming parts from the
// catalog above; the server fetches the data, and widgets/dashboard draws it.
export function registerDashboardTool(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "show_dashboard",
    {
      title: "Show a sales dashboard",
      description:
        "Show the user an interactive screen about their company's sales, put together from the parts you choose. Use this for any question about how " +
        "sales are going: results of a period, trends, best sellers, top customers, cities, categories, comparisons, a forecast, products that don't sell. " +
        "Choose the FEWEST parts that answer the question, usually one or two, the most important first. Examples: 'how did we do last quarter?' is " +
        "key_numbers and a chart by month; 'what are our best sellers?' is one chart by product; 'compare November with December' is key_numbers with " +
        "compareWith. You choose the parts and the period only; the server supplies every number. To look up single orders use list_orders, to record " +
        "one open_order_form, and for a report to be approved and published generate_sales_report. If no part fits, such as a question about profit or " +
        "costs, say that the data doesn't hold it instead of showing something else. When the app shows the screen, don't repeat its numbers: add one or " +
        "two sentences on what stands out.",
      inputSchema: z
        .strictObject({
          parts: z.array(part).min(1).max(MAX_PARTS).describe("The parts of the screen, from top to bottom."),
          from: day.optional().describe("First day to include, as YYYY-MM-DD. Leave out to start at the first order."),
          to: day.optional().describe("Last day to include, as YYYY-MM-DD. Leave out to run to the latest order."),
          compareWith: z.strictObject({ from: day, to: day }).optional().describe("An earlier period. key_numbers then also show the change since then. Use periods of the same length."),
        })
        .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "from must not be after to", path: ["from"] })
        .refine((v) => !v.compareWith || v.compareWith.from <= v.compareWith.to, { message: "compareWith.from must not be after compareWith.to", path: ["compareWith"] })
        .refine((v) => !v.compareWith || v.parts.some((p) => p.type === "key_numbers"), { message: "compareWith only changes key_numbers, so add that part", path: ["compareWith"] }),
      outputSchema: dashboardSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DASHBOARD_URI } },
    },
    async ({ parts, from, to, compareWith }) => {
      try {
        const needsDraft = parts.some((p) => p.type === "table" && p.show === "my_open_work");
        const [{ currency }, draft] = await Promise.all([getSettings(ctx), needsDraft ? userState(ctx).getDraft() : null]);
        const built = await forTenant(ctx, (db) => buildDashboard(db, ctx, parts, { from, to }, compareWith ?? null, draft));
        const dashboard: DashboardData = { currency, ...built };
        const { total } = dashboard;
        const text =
          `${UNTRUSTED}\nDashboard, ${periodText(dashboard.period)}${dashboard.comparedWith ? `, compared with ${periodText(dashboard.comparedWith)}` : ""}. Money in ${currency}. ` +
          `All sales of the period: ${total.orders} orders, ${total.units} units, revenue ${total.revenue}.\n` +
          (total.orders === 0 ? "There are no sales in this period.\n" : "") + dashboard.parts.map(partText).join("\n");
        return { content: [{ type: "text", text }], structuredContent: dashboard };
      } catch (error) {
        logProblem("show_dashboard failed", error);
        return toolError(TRY_AGAIN);
      }
    },
  );
}
