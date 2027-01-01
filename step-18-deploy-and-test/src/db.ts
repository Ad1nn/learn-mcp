import { env } from "cloudflare:workers";
import { Client } from "pg";
import { logProblem, traced } from "./observe";
import type { TenantContext } from "./tenant";

// The server's only door to the business data, and the tenant router. No other file may open
// a connection or name a database. Tools call forTenant(ctx, ...) and never learn which
// database answered.
//
// Each name below is a Hyperdrive binding in cloudflare.config.ts: Cloudflare's pool of open
// connections to one Neon database, signed in as sales_connector.
// - HYPERDRIVE: the shared database, where many small companies live side by side.
// - HYPERDRIVE_ENTERPRISE: one large company's own database.
// The next enterprise company adds a name here, a binding, and a row in the tenants table.
export const DATABASES = ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"] as const;
type DatabaseName = (typeof DATABASES)[number];

// Only the company and its database matter here. Both come from src/tenant.ts.
type Tenant = Pick<TenantContext, "orgId" | "database">;

// "read" makes Postgres refuse any write in the transaction, even one the role is allowed.
//
// A dedicated database gets exactly the same treatment as the shared one, company setting and
// row-level security included. If the router ever sent a company to the wrong database, it
// would find no rows there instead of someone else's.
export async function forTenant<T>(
  tenant: Tenant, work: (db: Client) => Promise<T>, mode: "read" | "write" = "read",
): Promise<T> {
  if (!tenant.orgId) throw new Error("forTenant needs a company.");
  return traced("db.transaction", { database: tenant.database, mode }, () => inTransaction(tenant, work, mode));
}

async function inTransaction<T>(tenant: Tenant, work: (db: Client) => Promise<T>, mode: "read" | "write"): Promise<T> {
  const db = new Client({ connectionString: env[tenant.database].connectionString });
  // Without a listener, a connection that drops mid-request is thrown as an unhandled 'error'
  // event and crashes the request. With one, it is logged and the running query fails
  // normally. Once we start closing, "the socket has been closed" is expected.
  let closing = false;
  db.on("error", (error) => {
    if (!closing) logProblem("Database connection error", error);
  });
  // A span of its own: a slow connection and a slow query have different causes.
  await traced("db.connect", { database: tenant.database }, () => db.connect());
  try {
    await db.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
    // Hyperdrive lends the same connection to one request after another, and the next one may
    // be for another company. So the company is set with set_config(..., true): true means
    // "until this transaction ends". A plain SET would last longer and could be inherited.
    // The company travels as a parameter, so it can never become part of the SQL. A runaway
    // query gives up after 5 seconds instead of holding the tool call open.
    await db.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', '5s', true)", [tenant.orgId]);
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    // Undo the transaction, but don't let a failed rollback hide the real error.
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    closing = true;
    // The transaction is already decided, so a failed goodbye must not turn a saved order
    // into an error.
    await db.end().catch(() => {});
  }
}

// Which tier is this company on, and where is its data? The answer is in the tenants table of
// the SHARED database (migration 009), and a company may read only its own row.
//
// No row means the shared tier: every new company starts there. Anything we don't recognise
// throws. Guessing "shared" for an enterprise company would save its orders in the wrong place.
export async function findTenantRow(orgId: string): Promise<{ tier: TenantContext["tier"]; database: DatabaseName }> {
  const { rows } = await forTenant({ orgId, database: "HYPERDRIVE" }, (db) =>
    db.query<{ tier: string; database: string }>("SELECT tier, database_binding AS database FROM tenants WHERE org_id = $1", [orgId]),
  );
  const row = rows[0];
  if (!row) return { tier: "shared", database: "HYPERDRIVE" };
  const database = DATABASES.find((name) => name === row.database);
  if (!database || (row.tier !== "shared" && row.tier !== "enterprise")) {
    throw new Error("The tenants table names a tier or a database this server doesn't have.");
  }
  return { tier: row.tier, database };
}
