// Lists which tools were called on the live server in a period, from the audit log. For the manual
// eval pass: type the prompts in order, then see which tool Claude chose for each.
//
//   npm run on -- production read-audit "2027-01-02 14:00" "2027-01-02 15:00" [ENTERPRISE_OWNER_URL]
//
// The times are this computer's. It reads as the owner, because the server itself can't read its log.
import pg from "pg";
import { databaseUrl } from "./database-url.ts";

const [from, to, variable = "OWNER_URL"] = process.argv.slice(2);
const start = new Date(from ?? "");
const end = new Date(to ?? "");
if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
  console.error('Usage: npm run on -- production read-audit "2027-01-02 14:00" "2027-01-02 15:00" [ENTERPRISE_OWNER_URL]');
  process.exit(1);
}
const db = new pg.Client({ connectionString: databaseUrl(variable).toString() });
db.on("error", (error) => console.error("Neon connection error:", error.message));
await db.connect();
try {
  const { rows } = await db.query<{ at: Date; action: string; result: string; duration_ms: number | null }>(
    "SELECT at, action, result, duration_ms FROM audit_log WHERE at BETWEEN $1 AND $2 AND app <> 'background' ORDER BY at LIMIT 500", [start, end]);
  for (const { at, action, result, duration_ms: ms } of rows) console.log(`${at.toLocaleTimeString("en-GB")}  ${action.padEnd(26)} ${result.padEnd(8)} ${ms ?? "-"} ms`);
  console.log(`${rows.length} call(s).`);
} finally {
  await db.end();
}
