import type { KeyNumbersPart } from "../../src/widget-data";
import { count, money } from "../shared/host";
import "./key-numbers.css";

type KeyNumber = KeyNumbersPart["numbers"][number];
const LABELS: Record<KeyNumber["name"], string> = {
  revenue: "Revenue",
  orders: "Orders",
  units: "Units sold",
  average_order_value: "Average order",
  expected_monthly_revenue: "Expected in a month",
};

// Both figures stand beside the percentage, and the direction is a word and not only a color.
function change(value: number, before: number, show: (n: number) => string): string {
  if (value === before) return `Same as before (${show(before)})`;
  const percent = before === 0 ? "" : ` ${count(Math.round(Math.abs((value - before) / before) * 1000) / 10)}%`;
  return `${value > before ? "▲ Up" : "▼ Down"}${percent} from ${show(before)}`;
}

export function KeyNumbers({ numbers, currency }: { numbers: KeyNumber[]; currency: string }) {
  return (
    <dl className="numbers">
      {numbers.map(({ name, value, before, note }) => {
        const show = (n: number) => (name === "orders" || name === "units" ? count(n) : money(currency, n));
        return (
          <div key={name} className="card">
            <dt>{LABELS[name]}</dt>
            <dd className="big">{value === null ? "–" : show(value)}</dd>
            {value !== null && before !== null && <dd className="soft">{change(value, before, show)}</dd>}
            {note && <dd className="soft">{note}</dd>}
          </div>
        );
      })}
    </dl>
  );
}
