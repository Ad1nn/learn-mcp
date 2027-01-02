import { useViewState, type App } from "@modelcontextprotocol/ext-apps/react";
import { useRef, useState } from "react";
import {
  confirmationSchema, createdOrderSchema, ORDER_MAY_BE_SAVED, orderFormSchema, ordersPageSchema,
  type CreatedOrderData, type OrderFormData, type OrdersPage,
} from "../../src/widget-data";
import { count, money, show, textOf, useToolResult, Waiting } from "../shared/host";

type Line = { product: string; quantity: string };
// Kept by the app where it can (useViewState), so that reopening the chat shows the saved order
// again, and not an empty form that invites saving it twice.
type FormState = {
  version: 1;
  customer: string;
  orderDate: string;
  lines: Line[];
  saved: CreatedOrderData | null;
  // The save got no clear answer, so the order may or may not be there.
  unsure: boolean;
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function OrderForm({ app, form }: { app: App; form: OrderFormData }) {
  const { currency, customers, products, draft } = form;
  const [state, setState] = useViewState<FormState>(app, {
    version: 1,
    customer: customers.find((c) => same(c.value, draft.customer ?? "") || same(c.label, draft.customer ?? ""))?.value ?? draft.customer ?? "",
    orderDate: draft.orderDate ?? "",
    lines: draft.items.length > 0 ? draft.items.map((i) => ({ product: i.product, quantity: String(i.quantity) })) : [{ product: "", quantity: "1" }],
    saved: null,
    unsure: false,
  });
  const [problem, setProblem] = useState("");
  // The server's question before it saves, in an app that shows no question of its own.
  const [question, setQuestion] = useState<{ summary: string; token: string } | null>(null);
  const [recent, setRecent] = useState<OrdersPage | null>(null);
  const [busy, setBusy] = useState(false);
  // State changes only on the next drawing, so two quick clicks could both see busy as false.
  const running = useRef(false);

  const change = (part: Partial<FormState>) => setState((before) => ({ ...before, ...part }));
  const changeLine = (at: number, part: Partial<Line>) =>
    setState((before) => ({ ...before, lines: before.lines.map((line, i) => (i === at ? { ...line, ...part } : line)) }));
  const priceOf = (name: string) => products.find((p) => same(p.name, name))?.price;
  const total = state.lines.reduce((sum, line) => sum + Math.round((priceOf(line.product) ?? 0) * Number(line.quantity) * 100), 0) / 100;

  // Quick help for the person only. The server checks everything again and has the last word.
  function mistake(): string {
    if (!state.customer.trim()) return "Choose a customer.";
    if (!form.moreCustomers && !customers.some((c) => same(c.value, state.customer))) return "That customer isn't on the list. Choose one from it.";
    for (const line of state.lines) {
      if (!line.product.trim()) return "Choose a product on every line, or remove the empty one.";
      if (!form.moreProducts && priceOf(line.product) === undefined) return `"${line.product}" isn't on the product list. Choose one from it.`;
      const quantity = Number(line.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10_000) return "Quantities are whole numbers from 1 to 10,000.";
    }
    if (new Set(state.lines.map((l) => l.product.trim().toLowerCase())).size < state.lines.length) return "The same product is there twice. Put it on one line.";
    return "";
  }

  async function once(work: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const save = (confirmation?: string) => once(async () => {
    const wrong = mistake();
    setProblem(wrong);
    if (wrong) return;
    setRecent(null);
    setQuestion(null);
    change({ unsure: false });
    try {
      // Back through the app to our server: the same create_order the model can call, with the
      // same checks on the person, their company, the names and the prices.
      const answer = await app.callServerTool({
        name: "create_order",
        arguments: {
          customer: state.customer.trim(),
          ...(state.orderDate ? { orderDate: state.orderDate } : {}),
          items: state.lines.map((l) => ({ product: l.product.trim(), quantity: Number(l.quantity) })),
          ...(confirmation ? { confirmation } : {}),
        },
      });
      if (answer.isError) {
        const asked = confirmationSchema.safeParse(answer.structuredContent);
        if (asked.success) return setQuestion(asked.data.confirmation);
        if (textOf(answer).includes(ORDER_MAY_BE_SAVED)) change({ unsure: true });
        else setProblem(textOf(answer) || "The order was not saved.");
        return;
      }
      const saved = createdOrderSchema.safeParse(answer.structuredContent);
      if (!saved.success) return change({ unsure: true });
      change({ saved: saved.data });
      // Tell the model, so it doesn't record the order again. Only our own words and numbers go
      // in, no names typed by people. Not every app takes this, and the order is saved either way.
      if (app.getHostCapabilities()?.updateModelContext) {
        const text = `The user saved order ${saved.data.orderNumber} with the order form (${money(currency, saved.data.total)}). It is recorded: don't create it again.`;
        await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => undefined);
      }
    } catch {
      // No answer, or a broken connection: we can't know how far it got.
      change({ unsure: true });
    }
  });

  const check = () => once(async () => {
    setProblem("");
    try {
      const answer = await app.callServerTool({ name: "list_orders", arguments: { customer: state.customer.trim(), limit: 5 } });
      const page = ordersPageSchema.safeParse(answer.structuredContent);
      if (!answer.isError && page.success) setRecent(page.data);
      else setProblem(textOf(answer) || "The orders could not be loaded.");
    } catch {
      setProblem("The orders could not be loaded. Try again in a few seconds.");
    }
  });

  if (state.saved) {
    const { orderNumber, orderDate, customer, items, total: paid } = state.saved;
    return (
      <div className="stack" role="status">
        <div><h1>Order {orderNumber} is saved</h1><p className="soft">{customer}, {orderDate}</p></div>
        <table>
          <thead><tr><th scope="col">Product</th><th scope="col" className="number">Quantity</th><th scope="col" className="number">Amount ({currency})</th></tr></thead>
          <tbody>{items.map((i) => <tr key={i.product}><td>{i.product}</td><td className="number">{count(i.quantity)}</td><td className="number">{count(i.amount)}</td></tr>)}</tbody>
        </table>
        <p><strong>Total {money(currency, paid)}</strong></p>
      </div>
    );
  }

  if (state.unsure) {
    return (
      <div className="stack">
        <div role="alert"><h1>This order may or may not be saved</h1><p className="soft">The answer from the server got lost. Look for it before you save again, so it isn't recorded twice.</p></div>
        {recent && (
          <table>
            <thead><tr><th scope="col">Latest orders</th><th scope="col">Date</th><th scope="col" className="number">Total ({currency})</th></tr></thead>
            <tbody>{recent.orders.map((o) => <tr key={o.orderNumber}><td>{o.orderNumber}</td><td className="date">{o.orderDate}</td><td className="number">{count(o.total)}</td></tr>)}</tbody>
          </table>
        )}
        <div className="row">
          <button className="main" onClick={check} disabled={busy}>{busy ? "Working…" : "Show this customer's latest orders"}</button>
          {recent && <button onClick={() => save()} disabled={busy}>It isn't there, save it again</button>}
        </div>
        {problem && <p className="problem" role="alert">{problem}</p>}
      </div>
    );
  }

  if (question) {
    return (
      <div className="stack" role="alert">
        <h1>Please check the order</h1>
        <p className="summary">{question.summary}</p>
        <div className="row">
          <button className="main" onClick={() => save(question.token)} disabled={busy}>{busy ? "Saving…" : "Yes, record it"}</button>
          <button onClick={() => setQuestion(null)} disabled={busy}>Go back</button>
        </div>
      </div>
    );
  }

  if (customers.length === 0 || products.length === 0) return <p className="soft">There are no customers or no products yet, so no order can be recorded.</p>;
  return (
    // Not a <form>: the frame may forbid submitting forms, and then the button would do nothing.
    <div className="stack">
      <h1>New order</h1>
      <div className="fields">
        <label>Customer<input list="customers" value={state.customer} maxLength={200} disabled={busy} onChange={(e) => change({ customer: e.target.value })} placeholder="Start typing a name" /></label>
        <label>Date (empty means today)<input type="date" value={state.orderDate} disabled={busy} onChange={(e) => change({ orderDate: e.target.value })} /></label>
      </div>
      <datalist id="customers">{customers.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</datalist>
      <datalist id="products">{products.map((p) => <option key={p.name} value={p.name}>{money(currency, p.price)}</option>)}</datalist>
      {state.lines.map((line, i) => (
        <div className="line" key={i}>
          <label>Product<input list="products" value={line.product} maxLength={200} disabled={busy} onChange={(e) => changeLine(i, { product: e.target.value })} placeholder="Start typing a name" /></label>
          <label>Quantity<input type="number" min={1} max={10_000} step={1} value={line.quantity} disabled={busy} onChange={(e) => changeLine(i, { quantity: e.target.value })} /></label>
          <button aria-label={`Remove line ${i + 1}`} disabled={busy || state.lines.length === 1} onClick={() => change({ lines: state.lines.filter((_, at) => at !== i) })}>Remove</button>
        </div>
      ))}
      <div className="row">
        <button disabled={busy || state.lines.length >= 20} onClick={() => change({ lines: [...state.lines, { product: "", quantity: "1" }] })}>Add a product</button>
      </div>
      <div className="row between">
        <span><strong>Total {money(currency, total)}</strong> <span className="soft">at today's prices</span></span>
        <button className="main" onClick={() => save()} disabled={busy}>{busy ? "Saving…" : "Save order"}</button>
      </div>
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  );
}

function Widget() {
  const { app, incoming } = useToolResult("OrderForm", orderFormSchema);
  if (incoming.state !== "ready" || !app) return <Waiting incoming={incoming.state === "ready" ? { state: "waiting" } : incoming} />;
  return <OrderForm app={app} form={incoming.data} />;
}

show(<Widget />);
