import { useState } from "react";
import { salesSummarySchema, type SalesSummaryData } from "../../src/widget-data";
import { count, money, plural, show, useToolResult, Waiting } from "../shared/host";
import "./chart.css";

type Row = SalesSummaryData["rows"][number];
const MEASURES = ["revenue", "orders", "units"] as const;
type Measure = (typeof MEASURES)[number];

const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const monthName = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
const nameOfMonth = (label: string) => monthName.format(new Date(`${label}-01T00:00:00Z`));

// The server leaves out months without sales. On a time axis that would hide a gap, so put
// them back as zeros.
function everyMonth(rows: Row[]): Row[] {
  const [first, last] = [rows[0]?.label, rows.at(-1)?.label];
  if (!first || !last) return rows;
  const all: Row[] = [];
  for (const day = new Date(`${first}-01T00:00:00Z`); all.length < 120; day.setUTCMonth(day.getUTCMonth() + 1)) {
    const label = day.toISOString().slice(0, 7);
    if (label > last) return all;
    all.push(rows.find((r) => r.label === label) ?? { label, orders: 0, units: 0, revenue: 0 });
  }
  return rows; // Ten years or more: too many bars, so show only the months there are.
}

// The top of the axis: the next round number (1, 2 or 5 and zeros) above the highest bar.
function roundUp(highest: number): number {
  const size = 10 ** Math.floor(Math.log10(Math.max(highest, 1)));
  return [1, 2, 5, 10].map((n) => n * size).find((n) => n >= highest)!;
}

function SalesChart() {
  const { incoming } = useToolResult("SalesChart", salesSummarySchema);
  const [measure, setMeasure] = useState<Measure>("revenue");
  const [pointed, setPointed] = useState<string | null>(null);
  if (incoming.state !== "ready") return <Waiting incoming={incoming} />;

  const { by, from, to, currency, total, truncated } = incoming.data;
  if (incoming.data.rows.length === 0) return <p className="soft">No sales to show for this period.</p>;
  const rows = by === "month" ? everyMonth(incoming.data.rows) : incoming.data.rows;
  const highest = Math.max(...rows.map((r) => r[measure]));
  const top = roundUp(highest);
  const details = (r: Omit<Row, "label">) => `${money(currency, r.revenue)}, ${plural(r.orders, "order")}, ${plural(r.units, "unit")}`;
  const active = rows.find((r) => r.label === pointed);
  // The same details on pointing, keyboard focus and touch.
  const pointing = (row: Row) => ({
    onPointerEnter: () => setPointed(row.label),
    onPointerLeave: () => setPointed(null),
    onFocus: () => setPointed(row.label),
    onBlur: () => setPointed(null),
    onClick: () => setPointed(row.label),
    "aria-label": `${row.label}: ${details(row)}`,
  });

  return (
    <div className="stack">
      <div>
        <h1>Sales by {by}</h1>
        <p className="soft">{from || to ? `${from ?? "First order"} to ${to ?? "latest order"}` : "All dates"}</p>
      </div>
      <div className="row" role="group" aria-label="What to show">
        {MEASURES.map((m) => (
          <button key={m} aria-pressed={m === measure} onClick={() => setMeasure(m)}>{m === "revenue" ? `Revenue (${currency})` : m === "orders" ? "Orders" : "Units"}</button>
        ))}
      </div>
      <p className="readout">{active ? <><strong>{active.label}</strong>: {details(active)}</> : <><strong>Total</strong>: {details(total)}</>}</p>
      {by === "month" ? (
        <div>
          <div className="chart">
            {[1, 0.5, 0].map((part) => (
              <div key={part} className="tick" style={{ top: `${(1 - part) * 100}%` }}><span>{short.format(top * part)}</span></div>
            ))}
            <div className="columns">
              {rows.map((row) => (
                <button key={row.label} className="column" {...pointing(row)}><i style={{ height: `${(row[measure] / top) * 100}%` }} /></button>
              ))}
            </div>
          </div>
          <div className="months" aria-hidden="true">
            {rows.map((row, i) => {
              // Few enough labels to stay readable, and the year wherever it starts.
              const every = Math.ceil(rows.length / 8);
              return <span key={row.label}>{i % every === 0 && <>{nameOfMonth(row.label)}<br />{i === 0 || rows[i - every]?.label.slice(0, 4) !== row.label.slice(0, 4) ? row.label.slice(0, 4) : ""}</>}</span>;
            })}
          </div>
        </div>
      ) : (
        <div className="bars">
          {rows.map((row, i) => (
            <button key={`${row.label} ${i}`} className="bar" {...pointing(row)}>
              <span className="name">{row.label}</span>
              {/* 70% at most, so the number after the longest bar still fits. */}
              <span className="track"><i style={{ width: `${(row[measure] / Math.max(highest, 1)) * 70}%` }} />{count(row[measure])}</span>
            </button>
          ))}
        </div>
      )}
      {truncated && <p className="soft">There are more rows than shown here. The total covers them all.</p>}
      <details>
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr><th scope="col">{by[0]!.toUpperCase() + by.slice(1)}</th><th scope="col" className="number">Orders</th><th scope="col" className="number">Units</th><th scope="col" className="number">Revenue ({currency})</th></tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={`${row.label} ${i}`}><td>{row.label}</td><td className="number">{count(row.orders)}</td><td className="number">{count(row.units)}</td><td className="number">{count(row.revenue)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

show(<SalesChart />);
