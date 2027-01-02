import { count } from "../shared/host";

// kind decides how a value looks. short is a code or a date, which never breaks over two lines. wideOnly hides a less important column on a phone.
export type Column = { key: string; label: string; kind: "text" | "short" | "number" | "money"; wideOnly?: boolean };
export type Cells = Record<string, string | number | null>;

const classOf = ({ kind, wideOnly }: Column) => [kind === "short" ? "short" : kind !== "text" && "number", wideOnly && "wide-only"].filter(Boolean).join(" ") || undefined;

// The one table of every screen. React shows each value as plain text, so a customer named
// "<img …>" is only a strange name.
export function Table({ columns, rows, currency }: { columns: Column[]; rows: Cells[]; currency: string }) {
  return (
    <table>
      <thead>
        <tr>{columns.map((c) => <th key={c.key} scope="col" className={classOf(c)}>{c.kind === "money" ? `${c.label} (${currency})` : c.label}</th>)}</tr>
      </thead>
      <tbody>
        {/* Two customers can share a name, so the place in the list is the key. */}
        {rows.map((row, i) => (
          <tr key={i}>
            {columns.map((c) => {
              const value = row[c.key] ?? null;
              return <td key={c.key} className={classOf(c)}>{value === null ? "–" : typeof value === "number" ? count(value) : value}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
