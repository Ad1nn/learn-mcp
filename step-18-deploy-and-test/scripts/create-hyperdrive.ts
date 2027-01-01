// Creates the Hyperdrive config in front of one database of an environment, signed in as
// sales_connector, with query caching off. Run it once per database, after giving
// sales_connector its password there:
//
//   npm run on -- staging connector-password shared
//   npm run on -- staging create-hyperdrive shared
//
// It is a script so that the password goes from the environment's file to Cloudflare without
// being typed or shown.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { databaseUrl, liveEnvironment } from "./database-url.ts";
import { TENANT_DATABASES } from "./tenant-databases.ts";

const database = TENANT_DATABASES.find((d) => d.name === process.argv[2]);
if (!database) {
  console.error(`Usage: npm run on -- staging|production create-hyperdrive ${TENANT_DATABASES.map((d) => d.name).join("|")}`);
  process.exit(1);
}
const url = databaseUrl(database.live.connector);
if (url.username !== "sales_connector") throw new Error(`${database.live.connector} must sign in as sales_connector, never as the owner.`);
const body = {
  name: `learn-mcp-step-18${liveEnvironment() === "staging" ? "-staging" : ""}${database.hyperdrive}`,
  origin: { scheme: "postgresql", host: url.hostname, port: Number(url.port || 5432), database: url.pathname.slice(1), user: url.username, password: url.password },
  caching: { disabled: true },
};
const cf = join(import.meta.dirname, "..", "node_modules", "cf", "bin", "cf");
const result = spawnSync(process.execPath, [cf, "hyperdrive", "create", "--body", JSON.stringify(body), ...process.argv.slice(3)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
// Never print the password, even if the output repeats it.
console.log((result.stdout + result.stderr).replaceAll(url.password, "<password>"));
console.log(`Put the new id at ${database.binding === "HYPERDRIVE" ? "hyperdrive" : "hyperdriveEnterprise"} in cloudflare.config.ts.`);
process.exitCode = result.status ?? 1;
