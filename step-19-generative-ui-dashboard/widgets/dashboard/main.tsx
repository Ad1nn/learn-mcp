import type { ReactNode } from "react";
import { dashboardSchema, type DashboardData, type DashboardPart, type TablePart } from "../../src/widget-data";
import { Chart } from "../library/chart";
import { KeyNumbers } from "../library/key-numbers";
import { Table } from "../library/table";
import { show, useToolResult, Waiting } from "../shared/host";

const TABLE_TITLES: Record<TablePart["show"], { title: string; empty: string }> = {
  products_not_sold: { title: "Products without a sale", empty: "Every product sold in this period." },
  repeat_customers: { title: "Customers who came back", empty: "No customer ordered more than once in this period." },
  largest_orders: { title: "Largest orders", empty: "No orders in this period." },
  my_open_work: { title: "Your open work", empty: "You have no draft order, import or report." },
};

// The registry: one component for each approved part. The model can name a part, and never draw
// one. A part that isn't here doesn't pass the schema, so it can't reach this switch.
function Part({ part, currency }: { part: DashboardPart; currency: string }): ReactNode {
  switch (part.type) {
    case "key_numbers":
      return <KeyNumbers numbers={part.numbers} currency={currency} />;
    case "chart": {
      const { type: _type, ...chart } = part;
      return <Chart {...chart} currency={currency} />;
    }
    case "table": {
      const { title, empty } = TABLE_TITLES[part.show];
      return (
        <section className="stack" aria-label={title}>
          <h2>{title}</h2>
          {part.rows.length === 0 ? <p className="soft">{empty}</p> : <Table columns={part.columns} rows={part.rows} currency={currency} />}
          {part.truncated && <p className="soft">There are more rows than shown here.</p>}
        </section>
      );
    }
  }
}

const periodText = ({ from, to }: DashboardData["period"]) => (from || to ? `${from ?? "First order"} to ${to ?? "latest order"}` : "All dates");
// Two parts don't depend on the dates: the estimate and the person's own open work.
const usesDates = (part: DashboardPart) =>
  part.type === "chart" || (part.type === "table" ? part.show !== "my_open_work" : part.numbers.some((n) => n.name !== "expected_monthly_revenue"));

function Dashboard() {
  const { incoming } = useToolResult("SalesDashboard", dashboardSchema);
  if (incoming.state !== "ready") return <Waiting incoming={incoming} />;
  const { period, comparedWith, currency, parts } = incoming.data;
  return (
    <div className="stack parts">
      {parts.some(usesDates) && <p className="soft">{periodText(period)}{comparedWith && `, compared with ${periodText(comparedWith)}`}</p>}
      {parts.map((part, i) => <Part key={i} part={part} currency={currency} />)}
    </div>
  );
}

show(<Dashboard />);
