import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { errorCode, forTenant } from "./db";
import { askFirst, confirmation } from "./confirm";
import { announceEvents } from "./event-delivery";
import { createOrder, listOrders, orderFormChoices, OrderProblem, previewOrder } from "./orders";
import { line } from "./playbook";
import {
  answerQuestion, COMPARISON_NAMES, compareDesigns, describeSchema, QUESTION_NAMES, summarizeSales, type Row,
} from "./sales";
import { getSettings } from "./settings";
import { toolError, type TenantContext, type ToolError } from "./tenant";
import { oneLine, UNTRUSTED } from "./untrusted";
import { createdOrderSchema, ORDER_MAY_BE_SAVED, orderFormSchema, ordersPageSchema, salesSummarySchema, SUMMARY_GROUPS } from "./widget-data";
import { ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI } from "./widgets";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

const cell = z.union([z.string(), z.number(), z.null()]);

const from = z.iso.date().optional().describe("First day to include, as YYYY-MM-DD. Leave out to start at the first order.");
const to = z.iso.date().optional().describe("Last day to include, as YYYY-MM-DD. Leave out to run to the latest order.");
const inOrder = (v: { from?: string; to?: string }) => !v.from || !v.to || v.from <= v.to;
const NOT_IN_ORDER = { message: "from must not be after to", path: ["from"] };
const personTypedName = line(200);

const DATABASE_DOWN = "The sales database could not answer just now. Try again in a few seconds.";

// Runs one tool's database work. An OrderProblem is something the person can fix, so its
// message goes to the model. For anything else the model gets a plain message it can act on,
// and our logs get only the tool's name and the error's code: a Postgres message can quote a
// value from a row, and logs are read by more people than one company's data should be.
async function answer<T>(tool: string, work: Promise<T>, otherwise = DATABASE_DOWN): Promise<{ ok: true; value: T } | { ok: false; error: ToolError }> {
  try {
    return { ok: true, value: await work };
  } catch (error) {
    if (error instanceof OrderProblem) return { ok: false, error: toolError(error.message) };
    console.error(`${tool} failed:`, errorCode(error));
    return { ok: false, error: toolError(otherwise) };
  }
}

function asLines(rows: Row[]): string {
  return rows.map((row) => "- " + Object.entries(row).map(([key, value]) => `${key}: ${oneLine(String(value ?? "none"))}`).join(", ")).join("\n");
}

function periodText(first: string | undefined, last: string | undefined): string {
  return first || last ? `from ${first ?? "the first order"} to ${last ?? "the latest order"}` : "all dates";
}

// Six tools that read and one that writes. Three of them open a widget: registerAppTool is
// registerTool plus the link to the page (_meta.ui.resourceUri). Every one also answers in text, for
// the model and for apps that show no widgets. The company comes from the verified token; no
// tool accepts a company ID or SQL.
export function registerSalesTools(server: McpServer, ctx: TenantContext): void {
  const { orgId } = ctx;
  const read = <T>(tool: string, work: (db: Client) => Promise<T>) => answer(tool, forTenant(ctx, work));
  // For answers with money in them: the company's own currency comes along.
  const readMoney = <T>(tool: string, work: (db: Client) => Promise<T>) =>
    answer(tool, Promise.all([forTenant(ctx, work), getSettings(ctx)]).then(([data, { currency }]) => ({ data, currency })));

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show how the sales database is designed: its tables, columns, primary and foreign keys, rules, and how many rows " +
        "the signed-in user's company has in each table. Use this when the user asks how the data is organized, how tables " +
        "relate, or what is stored. It returns no sales figures: for those, use get_sales_summary or answer_business_question.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            table: z.string(),
            purpose: z.string().nullable(),
            rows: z.number().int(),
            columns: z.array(
              z.object({ name: z.string(), type: z.string(), required: z.boolean(), note: z.string().nullable() }),
            ),
            keysAndRules: z.array(z.string()),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      const result = await read("describe_schema", (db) => describeSchema(db, orgId));
      if (!result.ok) return result.error;
      const tables = result.value;
      const text = tables
        .map((t) => {
          const columns = t.columns.map((c) => `${c.name} ${c.type}${c.note ? ` (${c.note})` : ""}`).join("; ");
          return `${t.table} (${t.rows} rows): ${t.purpose ?? ""}\n  Columns: ${columns}\n  Keys and rules: ${t.keysAndRules.join("; ")}`;
        })
        .join("\n");
      return { content: [{ type: "text", text }], structuredContent: { tables } };
    },
  );

  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "Show an interactive table of single orders of the signed-in user's company, newest first, one page at a time: each order's " +
        "number, date, customer, city, number of products and total. Filter by period, customer or product. Use this when the user " +
        "wants to see, list or look up orders, such as 'show me last month's orders'. For totals, trends or best sellers use " +
        "get_sales_summary, which shows a chart, instead of adding up pages. To record an order use open_order_form or create_order. " +
        "When the app shows the table, don't repeat its rows in your reply. " +
        "If nextCursor is not null there are more orders: to show them, call again with the same filters and cursor set to it.",
      inputSchema: z
        .strictObject({
          from,
          to,
          customer: personTypedName.optional().describe("Only this customer's orders: the customer's full name or email address."),
          product: personTypedName.optional().describe("Only orders that include this product: its full name."),
          limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50."),
          cursor: z.string().max(100).optional().describe("nextCursor from the previous page. Leave out for the first page."),
        })
        .refine(inOrder, NOT_IN_ORDER),
      outputSchema: ordersPageSchema,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
    },
    async ({ limit, cursor, ...filters }) => {
      const result = await readMoney("list_orders", (db) => listOrders(db, orgId, filters, limit, cursor));
      if (!result.ok) return result.error;
      const { currency, data: { matching, orders, nextCursor } } = result.value;
      const text =
        orders.length === 0
          ? cursor ? "There are no more orders." : "No orders match. Either nothing fits the filters, or this company has no sales data yet."
          : `${UNTRUSTED}\n${orders.length} of ${matching.orders} matching order(s), newest first, money in ${currency}. ` +
            `All matching orders together: ${matching.revenue}.\n${asLines(orders)}` +
            (nextCursor ? `\nThere are more. For the next page, call again with the same filters and cursor: ${nextCursor}` : "\nThis is the last page.");
      return { content: [{ type: "text", text }], structuredContent: { currency, matching, orders, nextCursor } };
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Show an interactive bar chart of sales totals for the signed-in user's company, grouped by month (oldest first), product or " +
        "customer (highest revenue first): orders, units and revenue for each, plus the total for the whole period. Use this for " +
        "revenue over time, trends, best sellers and top customers, such as 'how are sales going?'. For single orders use " +
        "list_orders, which shows a table. For other questions, such as revenue by city or products that didn't sell, use " +
        "answer_business_question. When the app shows the chart, don't repeat every number.",
      inputSchema: z
        .strictObject({
          by: z.enum(SUMMARY_GROUPS).describe("What each row of the summary is about."),
          from,
          to,
          limit: z.number().int().min(1).max(50).default(12).describe("The most rows to return, 1 to 50."),
        })
        .refine(inOrder, NOT_IN_ORDER),
      outputSchema: salesSummarySchema,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: SALES_CHART_URI } },
    },
    async ({ by, from, to, limit }) => {
      const result = await readMoney("get_sales_summary", (db) => summarizeSales(db, orgId, by, from, to, limit));
      if (!result.ok) return result.error;
      const { currency, data: { total, rows, truncated } } = result.value;
      const text =
        rows.length === 0
          ? `Sales by ${by} (${periodText(from, to)}): nothing found. Either nothing matches, or this company has no sales data yet.`
          : `${UNTRUSTED}\nSales by ${by} (${periodText(from, to)}, money in ${currency}). ` +
            `Total: ${total.orders} orders, ${total.units} units, revenue ${total.revenue}.\n` +
            asLines(rows.map(({ label, ...numbers }) => ({ [by]: label, ...numbers }))) +
            (truncated ? "\nThere are more rows. Call again with a higher limit (up to 50) or a shorter period. The total covers them all." : "");
      return {
        content: [{ type: "text", text }],
        structuredContent: { by, from: from ?? null, to: to ?? null, currency, total, rows, truncated },
      };
    },
  );

  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Show an interactive form for recording a new order, with the company's customers, products and prices to pick from. It saves " +
        "nothing by itself: the user checks the order and presses Save. Use this when the user wants to record an order but some " +
        "details are missing, or asks for a form or to check the order first. Pass along whatever they already said, and it is filled " +
        "in. If they gave every detail and want it recorded now, use create_order. To see existing orders use list_orders.",
      inputSchema: z.strictObject({
        customer: personTypedName.optional().describe("The customer's name or email address, if the user named one."),
        orderDate: z.iso.date().optional().describe("The day of the order, as YYYY-MM-DD, if the user gave one."),
        items: z
          .array(z.strictObject({
            product: personTypedName.describe("The product's name."),
            quantity: z.number().int().min(1).max(10_000).default(1).describe("How many units, a whole number."),
          }))
          .max(20)
          .optional()
          .describe("Products the user already named."),
      }),
      outputSchema: orderFormSchema,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: ORDER_FORM_URI } },
    },
    async ({ customer, orderDate, items }) => {
      const result = await readMoney("open_order_form", (db) => orderFormChoices(db, orgId));
      if (!result.ok) return result.error;
      const { currency, data: choices } = result.value;
      const { customers, products } = choices;
      const text =
        customers.length === 0 || products.length === 0
          ? "This company has no customers or no products yet, so no order can be recorded."
          : "The order form is ready. Nothing is saved yet: the user saves it with the form's Save button, so don't call create_order for " +
            "this order. Only if the user says they see no form, ask for the missing details and then use create_order.\n" +
            `${UNTRUSTED}\nCustomers: ${customers.map((c) => oneLine(c.label)).join("; ")}${choices.moreCustomers ? "; and more" : ""}.\n` +
            `Products, prices in ${currency}: ${products.map((p) => `${oneLine(p.name)} (${p.price})`).join("; ")}${choices.moreProducts ? "; and more" : ""}.`;
      const draft = { customer: customer ?? null, orderDate: orderDate ?? null, items: items ?? [] };
      return { content: [{ type: "text", text }], structuredContent: { currency, ...choices, draft } };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Record a new order",
      description:
        "Record one new order for a customer of the signed-in user's company. It is saved at once, and no tool can change or delete " +
        "it, so only call this when the user has clearly asked for this order and its customer, products and quantities are all known. " +
        "If the user is adding products over several messages, use add_to_draft instead. If something is missing, or the user wants a form, use open_order_form: its Save button calls this tool, so never " +
        "call it yourself for an order the user is filling in there. Prices come from today's catalog and can't be chosen. The customer and products must already exist; " +
        "if a name isn't found, the error lists the valid ones. It asks the user to confirm first. Each confirmed call records another order, so don't repeat a call that worked.",
      // strict: an unexpected field, such as a price, is refused instead of silently ignored.
      inputSchema: z.strictObject({
        customer: personTypedName.describe("The customer's full name or email address."),
        orderDate: z.iso.date().optional().describe("The day of the order, as YYYY-MM-DD, not in the future. Leave out for today."),
        items: z
          .array(
            z.strictObject({
              product: personTypedName.describe("The product's full name."),
              quantity: z.number().int().min(1).max(10_000).describe("How many units, a whole number."),
            }),
          )
          .min(1)
          .max(20)
          .describe("One entry per product, 1 to 20."),
        confirmation,
      }),
      outputSchema: createdOrderSchema,
      // It adds a row and changes nothing that exists, so it isn't destructive. But calling it
      // twice makes two orders, so it isn't idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ confirmation: token, ...order }, request) => {
      // Before saving, so that a problem here can't make a saved order look like a failed one.
      const settings = await answer("create_order", getSettings(ctx));
      if (!settings.ok) return settings.error;
      const { currency } = settings.value;
      const preview = await answer("create_order", forTenant(ctx, (db) => previewOrder(db, orgId, order)));
      if (!preview.ok) return preview.error;
      const { customer, email, orderDate, items, total } = preview.value;
      const asked = await askFirst(ctx, request, {
        tool: "create_order", args: order, type: "RECORD",
        summary: `Record this order? It can't be changed or deleted afterwards.\nCustomer: ${oneLine(customer)} (${email}). Date: ${orderDate}.\n` +
          items.map((i) => `- ${oneLine(i.product)}: ${i.quantity} x ${i.unitPrice} = ${i.amount}\n`).join("") + `Total: ${currency} ${total}`,
      }, token);
      if (asked) return asked;
      const result = await answer(
        "create_order",
        forTenant(ctx, (db) => createOrder(db, ctx, order), "write"),
        // If the connection dropped at the very end, we can't know whether the order was saved.
        ORDER_MAY_BE_SAVED,
      );
      if (!result.ok) return result.error;
      const created = result.value;
      // The order's events are saved with it. This only says "there is something to send", so no
      // app that listens can slow this call down.
      await announceEvents(ctx);
      const text =
        `Order ${created.orderNumber} is saved, dated ${created.orderDate}.\n${UNTRUSTED}\n` +
        `Customer: ${oneLine(created.customer)}. Total: ${currency} ${created.total}.\n${asLines(created.items)}`;
      return { content: [{ type: "text", text }], structuredContent: { currency, ...created } };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Get real sales figures for the signed-in user's company by choosing one of seven questions: " +
        "revenue_by_category; revenue_by_city; " +
        "average_order_value; orders_per_month; repeat_customers (more than one order); products_not_sold " +
        "(no sale in the date range); largest_orders. Use from and to for a period such as last month or a quarter. " +
        "For revenue by month, product or customer use get_sales_summary, and for a list of orders use list_orders. " +
        "Money is in the company's own currency, named in the answer. If no question fits what the user asked, say so instead of guessing.",
      inputSchema: z
        .strictObject({
          question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
          from,
          to,
          limit: z.number().int().min(1).max(50).default(12).describe("The most rows to return, 1 to 50."),
        })
        .refine(inOrder, NOT_IN_ORDER),
      outputSchema: z.object({
        question: z.enum(QUESTION_NAMES),
        about: z.string(),
        from: z.string().nullable(),
        to: z.string().nullable(),
        currency: z.string(),
        rows: z.array(z.record(z.string(), cell)),
        truncated: z.boolean(),
      }),
      annotations: READ_ONLY,
    },
    async ({ question, from, to, limit }) => {
      const result = await readMoney("answer_business_question", (db) => answerQuestion(db, orgId, question, from, to, limit));
      if (!result.ok) return result.error;
      const { currency, data: { about, rows, truncated } } = result.value;
      const period = periodText(from, to);
      const text =
        rows.length === 0
          ? `${about} (${period}): nothing found. Either nothing matches, or this company has no sales data yet.`
          : `${UNTRUSTED}\n${about} (${period}, money in ${currency}):\n${asLines(rows)}` +
            (truncated ? `\nThere are more rows. Call again with a higher limit (up to 50) or a shorter period.` : "");
      return {
        content: [{ type: "text", text }],
        structuredContent: { question, about, from: from ?? null, to: to ?? null, currency, rows, truncated },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the old spreadsheet with the database",
      description:
        "Run the same revenue question on the company's old flat spreadsheet and on the normalized database, and report " +
        "where the answers differ and which design problems cause it, with real examples. Use this when the user asks why the " +
        "old spreadsheet was wrong, why a customer had two cities, or why normalization matters. " +
        "For current sales figures use get_sales_summary or answer_business_question: the spreadsheet's figures are known to be wrong.",
      inputSchema: z.strictObject({
        question: z.enum(COMPARISON_NAMES).default("revenue_by_city").describe("Which revenue report to run on both designs."),
      }),
      outputSchema: z.object({
        question: z.enum(COMPARISON_NAMES),
        currency: z.string(),
        flatTotal: z.number(),
        normalizedTotal: z.number(),
        differences: z.array(z.object({ label: z.string(), flat: z.number().nullable(), normalized: z.number().nullable() })),
        anomalies: z.array(z.object({ problem: z.string(), why: z.string(), examples: z.array(z.string()) })),
      }),
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      const result = await readMoney("compare_designs", (db) => compareDesigns(db, orgId, question));
      if (!result.ok) return result.error;
      const { currency, data: c } = result.value;
      const differences = c.differences.map((d) => `- ${d.label}: spreadsheet ${d.flat ?? "missing"}, database ${d.normalized ?? "missing"}`);
      const anomalies = c.anomalies.map((a) => `- ${a.problem}. ${a.why} Examples: ${a.examples.join(" | ")}`);
      const text =
        c.differences.length === 0 && c.anomalies.length === 0
          ? "No differences found. Either both designs agree, or this company has no sales data yet."
          : `${UNTRUSTED}\n${question} in ${currency}. Spreadsheet total: ${c.flatTotal}. Database total: ${c.normalizedTotal}.\n` +
            `Where they differ:\n${differences.join("\n") || "- nowhere"}\nProblems in the spreadsheet:\n${anomalies.join("\n") || "- none"}`;
      return { content: [{ type: "text", text }], structuredContent: { question, currency, ...c } };
    },
  );
}
