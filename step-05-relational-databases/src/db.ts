import { env } from "cloudflare:workers";
import { Client } from "pg";

// The server's only door to the business database (Neon Postgres). D1 still holds the
// sign-in data; everything about sales lives here.
//
// One Client per request, closed when the request is done. A Worker may be torn down at
// any moment and runs as many copies, so a connection kept in memory between requests
// would be a bug (book lesson 17.4). Step 6 puts Hyperdrive in front of Neon, which keeps
// warm connections for us, so opening one per request stays cheap.

// pg 8 treats sslmode=require as verify-full (check the certificate AND the host name),
// and warns that pg 9 will weaken "require". Asking for verify-full keeps the strong check
// whatever the pasted connection string says.
function connectionString(): string {
  const url = new URL(env.DATABASE_URL);
  url.searchParams.set("sslmode", "verify-full");
  return url.toString();
}

// Every query the tools run is read-only in this step, so the transaction says so too.
// Even if a bug slipped an UPDATE into a tool's SQL, Postgres itself would refuse it.
export async function withReadOnlyDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: connectionString() });
  // Without a listener, a connection that drops mid-request (Neon scaling to zero, a
  // network blip) is thrown as an unhandled 'error' event and crashes the request.
  // With one, it is logged and the query that was running fails normally.
  // We log the message only: an error object can carry connection details.
  // Once we start closing, "the socket has been closed" is expected, so it isn't logged.
  let closing = false;
  db.on("error", (error) => {
    if (!closing) console.error("Neon connection error:", error.message);
  });
  await db.connect();
  try {
    // A runaway query gives up after 5 seconds instead of holding the tool call open. SET
    // LOCAL lasts only until this transaction ends. Both statements go in one trip.
    await db.query("BEGIN READ ONLY; SET LOCAL statement_timeout = '5s'");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    // Undo the transaction, but don't let a failed rollback hide the real error.
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    closing = true;
    await db.end();
  }
}
