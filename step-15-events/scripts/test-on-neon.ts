// The short check before a deploy: the tests about keeping companies apart, on the real Neon test
// databases. The full test run uses a Postgres on this computer, which is much faster.
//
//   npm run db:migrate -- NEON_TEST_OWNER_URL
//   npm run db:migrate -- NEON_ENTERPRISE_TEST_OWNER_URL
//   npm run test:neon
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const vitest = join(import.meta.dirname, "..", "node_modules", "vitest", "vitest.mjs");
// Long limits, because Neon can be far away.
const limits = ["--testTimeout=300000", "--hookTimeout=300000"];
const run = (file: string, only: string) =>
  spawnSync(process.execPath, [vitest, "run", file, "-t", only, ...limits], { stdio: "inherit", env: { ...process.env, TEST_ON_NEON: "1" } }).status ?? 1;

const failed = run("test/events.test.ts", "companies stay apart") + run("test/tenant-isolation.test.ts", "passes the data matrix|list_recent_events|forgets the company");
process.exitCode = failed ? 1 : 0;
