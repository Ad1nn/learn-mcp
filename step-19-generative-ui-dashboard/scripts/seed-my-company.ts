// Copies the demo company's sales into YOUR company, so your signed-in account sees them.
//
//   npm run on -- production seed-my-company <your company's ID> OWNER_URL       a shared-tier company
//   npm run on -- production seed-my-company <your company's ID> ENTERPRISE_OWNER_URL   the enterprise company
//
// Your company's ID is the id column of the organization table in the D1 sign-in database.
// This is a script you run by hand, not a tool: no tool ever takes a company ID as input.
import pg from "pg";
import { databaseUrl } from "./database-url.ts";
import { actAs, copyDemoSales, DEMO_COMPANY } from "./demo-copies.ts";

const [orgId, variable] = process.argv.slice(2);
if (!orgId || !variable || orgId === DEMO_COMPANY) {
  console.error("Usage: npm run on -- production seed-my-company <your company's ID> OWNER_URL | ENTERPRISE_OWNER_URL");
  process.exit(1);
}
const target = databaseUrl(variable);

const db = new pg.Client({ connectionString: target.toString() });
db.on("error", (error) => console.error("Neon connection error:", error.message));
await db.connect();
try {
  console.log(`Copying the demo sales into company ${orgId} on ${target.hostname} (from ${variable})`);
  // One transaction: you get the whole copy or none of it.
  await db.query("BEGIN");
  await actAs(db, orgId);
  const { rows } = await db.query<{ taken: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM customers WHERE org_id = $1)
         OR EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1) AS taken`,
    [orgId],
  );
  if (rows[0]?.taken) throw new Error("This company already has sales data, so nothing was copied.");
  for (const { table, rows: count } of await copyDemoSales(db, orgId)) console.log(`  ${table}: ${count} row(s)`);
  await db.query("COMMIT");
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
