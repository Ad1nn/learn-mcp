// Creates the Hyperdrive config in front of the step-06 branch, signed in as sales_connector,
// with query caching off. Run it once: npm run hyperdrive:create
// (that first gives sales_connector its password, with connector-password.ts).
//
// It is a script so that the address, which holds a password, goes from .env to Wrangler
// without being typed or shown.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { databaseUrl } from "./database-url.ts";

const url = databaseUrl("STEP06_CONNECTOR_URL");
if (url.username !== "sales_connector") throw new Error("STEP06_CONNECTOR_URL must sign in as sales_connector, never as the owner.");
// Hyperdrive has its own setting for this, and always uses TLS to the database.
url.searchParams.set("sslmode", "require");

const wrangler = join(import.meta.dirname, "..", "node_modules", "wrangler", "bin", "wrangler.js");
const result = spawnSync(
  process.execPath,
  [wrangler, "hyperdrive", "create", "learn-mcp-step-06", `--connection-string=${url}`, "--caching-disabled"],
  // CI=1 stops Wrangler asking to edit wrangler.jsonc itself.
  { encoding: "utf8", env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] },
);
// Never print the password, even if Wrangler's output repeats the address.
console.log((result.stdout + result.stderr).replaceAll(url.password, "<password>"));
process.exitCode = result.status ?? 1;
