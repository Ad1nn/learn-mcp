import { useState } from "react";
import { ordersPageSchema, type OrdersPage } from "../../src/widget-data";
import { Table, type Column } from "../library/table";
import { count, money, plural, show, textOf, useToolResult, Waiting } from "../shared/host";

const COLUMNS: Column[] = [
  { key: "orderNumber", label: "Order", kind: "short" }, { key: "orderDate", label: "Date", kind: "short" }, { key: "customer", label: "Customer", kind: "text" },
  { key: "city", label: "City", kind: "short", wideOnly: true }, { key: "products", label: "Products", kind: "number", wideOnly: true }, { key: "total", label: "Total", kind: "money" },
];

function OrdersTable() {
  const { app, args, incoming } = useToolResult("OrdersTable", ordersPageSchema);
  // Pages fetched with the button, after the first one the model asked for.
  const [more, setMore] = useState<OrdersPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  if (incoming.state !== "ready") return <Waiting incoming={incoming} />;

  const pages = [incoming.data, ...more];
  const orders = pages.flatMap((page) => page.orders);
  const { currency, matching } = incoming.data;
  const { nextCursor } = pages.at(-1)!;

  // The widget can't reach our server itself. It asks the app, and the app calls the tool with
  // the person's own token, so the server checks who they are and their company again.
  async function loadMore() {
    if (!app) return;
    setLoading(true);
    setProblem("");
    try {
      const answer = await app.callServerTool({ name: "list_orders", arguments: { ...args, cursor: nextCursor } });
      const page = answer.isError ? null : ordersPageSchema.safeParse(answer.structuredContent);
      if (page?.success) setMore((before) => [...before, page.data]);
      else setProblem(textOf(answer) || "The next orders could not be loaded.");
    } catch {
      setProblem("The next orders could not be loaded. Try again in a few seconds.");
    } finally {
      setLoading(false);
    }
  }

  if (orders.length === 0) return <p className="soft">No orders to show.</p>;
  return (
    <div className="stack">
      <div>
        <h1>{plural(matching.orders, "order")}</h1>
        <p className="soft">{money(currency, matching.revenue)} in total, newest first</p>
      </div>
      <Table columns={COLUMNS} rows={orders} currency={currency} />
      <div className="row">
        {/* Without the filters (args) the next page would be of other orders, so then there is no button. */}
        {nextCursor && args && <button onClick={loadMore} disabled={loading}>{loading ? "Loading…" : "Load more"}</button>}
        <span className="soft" role="status">Showing {count(orders.length)} of {count(matching.orders)}</span>
      </div>
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  );
}

show(<OrdersTable />);
