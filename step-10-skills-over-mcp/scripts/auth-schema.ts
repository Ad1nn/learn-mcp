// Used ONLY by Better Auth's CLI to work out which tables our plugins need:
//   npx auth generate --config scripts/auth-schema.ts --output migrations/<file>.sql
// The CLI runs in Node.js, where there is no D1, so we hand it an empty in-memory
// SQLite database (the same SQL dialect as D1). It compares our config with that empty
// database and writes the CREATE TABLE statements we then apply to D1 with Wrangler.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth";

const fakeEnv = {
  AUTH_DB: new DatabaseSync(":memory:"),
  BETTER_AUTH_URL: "http://localhost:8787",
  BETTER_AUTH_SECRET: "only-used-to-generate-the-schema-not-a-real-secret",
} as unknown as Env; // A Node SQLite database standing in for D1, only for this script.

export const auth = createAuth(fakeEnv);
