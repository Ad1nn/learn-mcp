// Copies the demo company's sales into YOUR company, so your signed-in account sees them.
//
//   npm run db:seed-my-company -- <your company's ID>                 uses DATABASE_URL
//   npm run db:seed-my-company -- <your company's ID> STEP05_DATABASE_URL      uses another variable
//
// Your company's ID is the id column of the organization table in the D1 sign-in database.
// This is a script you run by hand, not a tool: no tool ever takes a company ID as input.
import pg from "pg";
import { COPIES, DEMO_COMPANY } from "./demo-copies.ts";

const [orgId, variable = "DATABASE_URL"] = process.argv.slice(2);
const given = process.env[variable];
if (!orgId || orgId === DEMO_COMPANY || !given) {
  console.error(
    given
      ? "Usage: npm run db:seed-my-company -- <your company's ID>"
      : `${variable} is not set. Add it to .dev.vars (never to a committed file), then run this again.`,
  );
  process.exit(1);
}
// The direct address and the strict certificate check, for the reasons in migrate.ts.
const target = new URL(given);
target.hostname = target.hostname.replace("-pooler.", ".");
target.searchParams.set("sslmode", "verify-full");

const db = new pg.Client({ connectionString: target.toString() });
db.on("error", (error) => console.error("Neon connection error:", error.message));
await db.connect();
try {
  console.log(`Copying the demo sales into company ${orgId} on ${target.hostname} (from ${variable})`);
  // One transaction: you get the whole copy or none of it.
  await db.query("BEGIN");
  const { rows } = await db.query<{ taken: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM customers WHERE org_id = $1)
         OR EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1) AS taken`,
    [orgId],
  );
  if (rows[0]?.taken) throw new Error("This company already has sales data, so nothing was copied.");
  for (const [table, sql] of COPIES) {
    const { rowCount } = await db.query(sql, [orgId, DEMO_COMPANY]);
    console.log(`  ${table}: ${rowCount} row(s)`);
  }
  await db.query("COMMIT");
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
