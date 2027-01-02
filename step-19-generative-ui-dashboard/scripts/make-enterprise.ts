// Moves a company to the enterprise tier: from its next request on, its data is in the
// dedicated database. Run by the platform operator (you), never by a tool.
//
//   npm run on -- production make-enterprise <company ID>
//
// It moves no data. So it refuses a company that already has some in the shared database:
// those rows would seem to vanish. Do this right after the company is created.
import pg from "pg";
import { databaseUrl } from "./database-url.ts";
import { actAs } from "./demo-copies.ts";

const orgId = process.argv[2];
if (!orgId) {
  console.error("Usage: npm run on -- production make-enterprise <company ID>");
  process.exit(1);
}
// The shared database: the only one whose tenants table is read.
const target = databaseUrl("OWNER_URL");
const db = new pg.Client({ connectionString: target.toString() });
db.on("error", (error) => console.error("Neon connection error:", error.message));
await db.connect();
try {
  await db.query("BEGIN");
  await actAs(db, orgId);
  const { rows } = await db.query<{ used: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM customers WHERE org_id = $1) OR EXISTS (SELECT 1 FROM orders WHERE org_id = $1)
         OR EXISTS (SELECT 1 FROM products WHERE org_id = $1) OR EXISTS (SELECT 1 FROM company_settings WHERE org_id = $1)
         OR EXISTS (SELECT 1 FROM company_playbooks WHERE org_id = $1)
         OR EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1) AS used`,
    [orgId],
  );
  if (rows[0]?.used) throw new Error("This company already has data in the shared database. Move that first, then run this again.");
  await db.query(
    `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
     ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, database_binding = excluded.database_binding`,
    [orgId],
  );
  await db.query("COMMIT");
  console.log(`Company ${orgId} is now on the enterprise tier.`);
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
