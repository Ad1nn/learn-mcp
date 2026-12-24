// Creates the Hyperdrive config in front of one live tenant database, signed in as
// sales_connector, with query caching off. Run it once per database, after giving
// sales_connector its password there:
//
//   npm run db:connector-password -- shared && npm run hyperdrive:create -- shared
//
// It is a script so that the address, which holds a password, goes from .env to Wrangler
// without being typed or shown.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { databaseUrl } from "./database-url.ts";
import { TENANT_DATABASES } from "./tenant-databases.ts";

const database = TENANT_DATABASES.find((d) => d.name === process.argv[2]);
if (!database) {
  console.error(`Usage: npm run hyperdrive:create -- ${TENANT_DATABASES.map((d) => d.name).join(" | ")}`);
  process.exit(1);
}
const url = databaseUrl(database.live.connector);
if (url.username !== "sales_connector") throw new Error(`${database.live.connector} must sign in as sales_connector, never as the owner.`);
// Hyperdrive has its own setting for this, and always uses TLS to the database.
url.searchParams.set("sslmode", "require");

const wrangler = join(import.meta.dirname, "..", "node_modules", "wrangler", "bin", "wrangler.js");
const result = spawnSync(
  process.execPath,
  [wrangler, "hyperdrive", "create", database.hyperdrive, `--connection-string=${url}`, "--caching-disabled"],
  // CI=1 stops Wrangler asking to edit wrangler.jsonc itself.
  { encoding: "utf8", env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] },
);
// Never print the password, even if Wrangler's output repeats the address.
console.log((result.stdout + result.stderr).replaceAll(url.password, "<password>"));
console.log(`Put the new id next to ${database.binding} in wrangler.jsonc.`);
process.exitCode = result.status ?? 1;
