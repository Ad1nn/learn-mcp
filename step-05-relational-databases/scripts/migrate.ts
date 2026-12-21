// Applies the numbered SQL files in db/migrations/ to a Neon database, once each, in order.
//
//   npm run db:migrate                 uses DATABASE_URL from .dev.vars (your dev branch)
//   npm run db:migrate -- STEP05_DATABASE_URL   uses the variable you name instead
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
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const MIGRATIONS_DIR = join(import.meta.dirname, "..", "db", "migrations");

const variable = process.argv[2] ?? "DATABASE_URL";
const given = process.env[variable];
if (!given) {
  console.error(`${variable} is not set. Add it to .dev.vars (never to a committed file), then run this again.`);
  process.exit(1);
}

const target = new URL(given);
// Neon's console gives a POOLED address (its host ends in "-pooler"), which shares
// connections between clients one transaction at a time. That suits the Worker's short
// queries, but a migration needs a connection of its own: the advisory lock below lasts
// for the whole session, and a pooler could hand our session to someone else. The
// direct address is the same host without "-pooler" (Neon docs: connection pooling).
target.hostname = target.hostname.replace("-pooler.", ".");
// pg 8 treats sslmode=require as verify-full (check the certificate AND the host name),
// and warns that pg 9 will weaken "require". Asking for verify-full keeps the strong check.
target.searchParams.set("sslmode", "verify-full");
const connectionString = target.toString();

// Say where we are about to write, without printing the password.
console.log(`Migrating database "${target.pathname.slice(1)}" on ${target.hostname} (from ${variable})`);

const files = readdirSync(MIGRATIONS_DIR)
  .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
  .sort();

const db = new pg.Client({ connectionString });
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
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.end();
}
