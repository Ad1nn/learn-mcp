// Applies the numbered SQL files in db/migrations/ to EVERY tenant database, once each, in order.
//
//   npm run db:migrate                     every live database: the shared one and each dedicated one
//   npm run db:migrate -- TEST_OWNER_URL   only the database whose variable in .env you name
//
// It runs in Node.js on your computer, not in the Worker: changing the schema is a job
// you start on purpose, never something a request does by accident.
//
// The rules it enforces (book lesson 19.6):
// - Files run in name order, so name them 001_..., 002_..., and never renumber them.
// - Each file runs inside its own transaction: it applies completely, or not at all.
// - public.schema_migrations records every file that ran, with a checksum of its text.
//   A file that already ran is skipped, and one that was EDITED after it ran stops the
//   run: to change the schema again, add a new numbered file instead.
// - If one database fails, the others still get their migrations, and the run ends as failed.
//   Fix the cause and run it again: databases that are up to date are left alone.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { databaseUrl } from "./database-url.ts";
import { LIVE_OWNERS } from "./tenant-databases.ts";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "db", "migrations");
const files = readdirSync(MIGRATIONS_DIR)
  .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
  .sort();

async function migrate(variable: string): Promise<void> {
  // Always the owner, on the direct address: the advisory lock below lasts for the whole
  // session, and a pooler could hand our session to someone else.
  const target = databaseUrl(variable);
  // Say where we are about to write, without printing the password.
  console.log(`Migrating database "${target.pathname.slice(1)}" on ${target.hostname} (from ${variable})`);

  const db = new pg.Client({ connectionString: target.toString() });
  db.on("error", (error) => console.error("Neon connection error:", error.message));
  await db.connect();
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name       text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    // Two runs at once (two terminals, or CI and you) could both apply the same file.
    // An advisory lock lets only one run in; a second run stops at once with a clear
    // message instead of waiting forever. The lock ends with this connection.
    const { rows: lock } = await db.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext('schema_migrations')) AS ok");
    if (!lock[0]?.ok) {
      throw new Error("Another migration run holds the lock on this database. Wait for it to finish, then run this again.");
    }

    const { rows } = await db.query<{ name: string; checksum: string }>("SELECT name, checksum FROM public.schema_migrations");
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));

    let ran = 0;
    for (const name of files) {
      // Git on Windows may turn line endings into CRLF. That isn't an edit, so use LF always.
      const sql = readFileSync(join(MIGRATIONS_DIR, name), "utf8").replaceAll("\r\n", "\n");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const previous = applied.get(name);
      if (previous === checksum) continue;
      if (previous !== undefined) {
        throw new Error(
          `${name} was changed after it was applied. Put the original back and make the change in a new numbered migration.`,
        );
      }
      process.stdout.write(`Applying ${name} ... `);
      await db.query("BEGIN");
      try {
        await db.query(sql);
        await db.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
        await db.query("COMMIT");
        console.log("done");
        ran++;
      } catch (error) {
        await db.query("ROLLBACK");
        console.log("failed, nothing from this file was kept");
        throw error;
      }
    }
    console.log(ran === 0 ? "Already up to date." : `Applied ${ran} migration(s).`);
  } finally {
    await db.end();
  }
}

const failed: string[] = [];
for (const variable of process.argv[2] ? [process.argv[2]] : LIVE_OWNERS) {
  try {
    await migrate(variable);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    failed.push(variable);
  }
}
if (failed.length > 0) {
  console.error(`NOT up to date: ${failed.join(", ")}. Fix this before you deploy.`);
  process.exitCode = 1;
}
