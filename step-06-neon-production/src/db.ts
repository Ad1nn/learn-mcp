import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { Identity } from "./identity";

// The server's only door to the business database. No other file may open a connection, and
// this one opens it only for a company: there is no way to run a query without one.
//
// env.HYPERDRIVE gives the address of Cloudflare's connection pool, which holds open
// connections to Neon as the role sales_connector. So a new Client per request is cheap: it
// borrows a warm connection for one transaction instead of making a new one across the world.
//
// Borrowed is the important word. The next request on the same connection may be for another
// company, so the company is set with set_config(..., true): true means "until this
// transaction ends". A plain SET would last longer and could be inherited by someone else.

// Only the company matters here, and it must come from the verified token (identity.ts).
type Tenant = Pick<Identity, "orgId">;

// "read" makes Postgres refuse any write in the transaction, even one the role is allowed.
export async function forTenant<T>(
  tenant: Tenant, work: (db: Client) => Promise<T>, mode: "read" | "write" = "read",
): Promise<T> {
  if (!tenant.orgId) throw new Error("forTenant needs a company.");
  const db = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  // Without a listener, a connection that drops mid-request is thrown as an unhandled 'error'
  // event and crashes the request. With one, it is logged and the running query fails
  // normally. Once we start closing, "the socket has been closed" is expected.
  let closing = false;
  db.on("error", (error) => {
    if (!closing) console.error("Database connection error:", errorCode(error));
  });
  await db.connect();
  try {
    await db.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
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

// What we may write to the logs about a database error. A Postgres message can quote a value
// from a row, so we log only its code, such as 23505 (duplicate) or 42501 (not allowed).
export function errorCode(error: unknown): string {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : "no code";
}
