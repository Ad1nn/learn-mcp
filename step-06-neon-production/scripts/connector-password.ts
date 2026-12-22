// Gives the role sales_connector a new random password on one branch, and saves the
// connector's address in .env. Nothing is printed. Run it after the migrations.
//
//   npm run db:connector-password -- dev | test | step06
//
// Each branch gets its own password, so the dev one can't open the live database. After
// changing the step06 password, Hyperdrive needs the new address too.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { databaseUrl, saveToEnvFile } from "./database-url.ts";

const BRANCHES: Record<string, { owner: string; connector: string }> = {
  dev: { owner: "DEV_OWNER_URL", connector: "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE" },
  test: { owner: "TEST_OWNER_URL", connector: "TEST_CONNECTOR_URL" },
  step06: { owner: "STEP06_OWNER_URL", connector: "STEP06_CONNECTOR_URL" },
};

const branch = BRANCHES[process.argv[2] ?? ""];
if (!branch) {
  console.error("Usage: npm run db:connector-password -- dev | test | step06");
  process.exit(1);
}

const url = databaseUrl(branch.owner);
const password = randomBytes(32).toString("base64url");
const db = new pg.Client({ connectionString: url.toString() });
db.on("error", (error) => console.error("Neon connection error:", error.message));
await db.connect();
try {
  // ALTER ROLE takes no $1 parameters, so escapeLiteral quotes the password safely.
  await db.query(`ALTER ROLE sales_connector PASSWORD ${db.escapeLiteral(password)}`);
} finally {
  await db.end();
}
url.username = "sales_connector";
url.password = password;
saveToEnvFile(branch.connector, url.toString());
console.log(`New password set for sales_connector on ${url.hostname}, and saved in .env as ${branch.connector}.`);
