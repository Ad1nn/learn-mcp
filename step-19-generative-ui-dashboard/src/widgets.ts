import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by npm run build:widgets from widgets/. Each is one HTML file with its script and styles inside.
import dashboard from "../dist/widgets/dashboard/index.html?raw";
import orderForm from "../dist/widgets/order-form/index.html?raw";
import ordersTable from "../dist/widgets/orders-table/index.html?raw";
import taskStatus from "../dist/widgets/task-status/index.html?raw";

// The address of each widget. A tool names one in _meta.ui.resourceUri; the app (Claude,
// ChatGPT) then reads that resource, shows it in a locked frame and hands it the tool's result.
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const DASHBOARD_URI = "ui://stockroom/dashboard.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";

const WIDGETS = [
  { uri: ORDERS_TABLE_URI, name: "Orders table", description: "A table of orders, for list_orders.", html: ordersTable },
  { uri: DASHBOARD_URI, name: "Sales dashboard", description: "Key numbers, charts and tables, put together from the parts that show_dashboard was asked for.", html: dashboard },
  { uri: ORDER_FORM_URI, name: "Order form", description: "A form to record an order, for open_order_form.", html: orderForm },
  { uri: TASK_STATUS_URI, name: "Task status", description: "The progress of a sales report, and then the report, for get_report_status.", html: taskStatus },
];

// The pages are the same for every company and hold no data. A company's data reaches a page
// only as the result of a tool call, made with that person's own token.
export function registerWidgets(server: McpServer): void {
  for (const { uri, name, description, html } of WIDGETS) {
    // An empty csp says the page needs no outside address at all, so the app blocks every one.
    const _meta = { ui: { csp: {}, prefersBorder: true } };
    registerAppResource(server, name, uri, { description, _meta }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta }],
    }));
  }
}
