// Gives the role sales_connector a new random password in one database, and saves the
// connector's address in .env, or in the environment's own file. Nothing is printed. Run it after the migrations.
//
//   npm run db:connector-password -- shared-test | enterprise-test
//   npm run on -- production connector-password shared | enterprise
//
// Each database gets its own password, so the test one can't open the live one, and the shared
// one can't open the enterprise company's. After changing a live password, Hyperdrive needs the
// new address too.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { databaseUrl, saveToEnvFile } from "./database-url.ts";
import { localVariable, TENANT_DATABASES } from "./tenant-databases.ts";

const TARGETS = Object.fromEntries(
  TENANT_DATABASES.flatMap(({ name, binding, live, test }) => [
    [name, { owner: live.owner, saveAs: [live.connector] }],
    // "npm run dev" uses the test databases, so their address also stands in for Hyperdrive.
    [`${name}-test`, { owner: test.owner, saveAs: [test.connector, localVariable(binding)] }],
  ]),
);

const target = TARGETS[process.argv[2] ?? ""];
if (!target) {
  console.error(`Usage: npm run db:connector-password -- ${Object.keys(TARGETS).join(" | ")}`);
  process.exit(1);
}

const url = databaseUrl(target.owner);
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
for (const variable of target.saveAs) saveToEnvFile(variable, url.toString());
console.log(`New password set for sales_connector on ${url.hostname}, and saved as ${target.saveAs.join(" and ")}.`);
