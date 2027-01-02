import { useState } from "react";
import { MEASURES, type ChartPart } from "../../src/widget-data";
import { count, money, plural } from "../shared/host";
import { Table } from "./table";
import "./chart.css";

type Row = ChartPart["rows"][number];
type Measure = ChartPart["measure"];
const TITLES: Record<ChartPart["by"], string> = { month: "Month", product: "Product", customer: "Customer", city: "City", category: "Category" };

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

export function Chart({ by, measure: first, rows: given, truncated, currency }: Omit<ChartPart, "type"> & { currency: string }) {
  const [measure, setMeasure] = useState<Measure>(first);
  const [pointed, setPointed] = useState<number | null>(null);
  const rows = by === "month" ? everyMonth(given) : given;
  const highest = Math.max(...rows.map((r) => r[measure]));
  const top = roundUp(highest);
  const details = (r: Row) => `${money(currency, r.revenue)}, ${plural(r.orders, "order")}, ${plural(r.units, "unit")}`;
  const active = pointed === null ? undefined : rows[pointed];
  // The same details on pointing, keyboard focus and touch.
  const pointing = (row: Row, i: number) => ({
    onPointerEnter: () => setPointed(i),
    onPointerLeave: () => setPointed(null),
    onFocus: () => setPointed(i),
    onBlur: () => setPointed(null),
    onClick: () => setPointed(i),
    "aria-label": `${row.label}: ${details(row)}`,
  });

  return (
    <section className="stack" aria-label={`Sales by ${by}`}>
      <h2>Sales by {by}</h2>
      {rows.length === 0 ? <p className="soft">No sales to show for this period.</p> : (
        <>
          <div className="row" role="group" aria-label="What to show">
            {MEASURES.map((m) => (
              <button key={m} aria-pressed={m === measure} onClick={() => setMeasure(m)}>{m === "revenue" ? `Revenue (${currency})` : m === "orders" ? "Orders" : "Units"}</button>
            ))}
          </div>
          <p className="readout soft">{active ? <><strong>{active.label}</strong>: {details(active)}</> : "Point at a bar, or tap it, for its figures."}</p>
          {by === "month" ? (
            <div>
              <div className="chart">
                {[1, 0.5, 0].map((part) => (
                  <div key={part} className="tick" style={{ top: `${(1 - part) * 100}%` }}><span>{short.format(top * part)}</span></div>
                ))}
                <div className="columns">
                  {rows.map((row, i) => (
                    <button key={row.label} className="column" {...pointing(row, i)}><i style={{ height: `${(row[measure] / top) * 100}%` }} /></button>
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
                <button key={i} className="bar" {...pointing(row, i)}>
                  <span className="name">{row.label}</span>
                  {/* 70% at most, so the number after the longest bar still fits. */}
                  <span className="track"><i style={{ width: `${(row[measure] / Math.max(highest, 1)) * 70}%` }} />{count(row[measure])}</span>
                </button>
              ))}
            </div>
          )}
          {truncated && <p className="soft">{by === "month" ? "Only the latest months are shown." : "There are more rows than shown here."}</p>}
          <details>
            <summary>Show as a table</summary>
            <Table currency={currency} rows={rows} columns={[
              { key: "label", label: TITLES[by], kind: "text" }, { key: "orders", label: "Orders", kind: "number" },
              { key: "units", label: "Units", kind: "number" }, { key: "revenue", label: "Revenue", kind: "money" },
            ]} />
          </details>
        </>
      )}
    </section>
  );
}
