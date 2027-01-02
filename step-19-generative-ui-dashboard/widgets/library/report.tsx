import type { SalesReport } from "../../src/widget-data";
import { money, plural } from "../shared/host";
import { Table, type Column } from "./table";

const columns = (head: string): Column[] => [
  { key: "name", label: head, kind: "text" }, { key: "orders", label: "Orders", kind: "number" }, { key: "revenue", label: "Revenue", kind: "money" },
];

export function Report({ report, currency }: { report: SalesReport; currency: string }) {
  const { total, months, topProducts, topCustomers } = report;
  if (total.orders === 0) return <p className="soft">There were no sales in this period.</p>;
  return (
    <>
      <p><strong>{money(currency, total.revenue)}</strong> from {plural(total.orders, "order")}, {plural(total.units, "unit")}</p>
      <Table columns={columns("Month")} currency={currency} rows={months.map((m) => ({ name: m.month, ...m }))} />
      <Table columns={columns("Top products")} currency={currency} rows={topProducts.slice(0, 5)} />
      <Table columns={columns("Top customers")} currency={currency} rows={topCustomers.slice(0, 5)} />
    </>
  );
}
