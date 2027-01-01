// Runs one of the scripts here against staging or production.
//
//   npm run on -- staging migrate
//   npm run on -- production compare-oracle
//
// The addresses of an environment are in a file of its own, .env.live-staging or
// .env.live-production, and only that one file is read. So a script can't mix the two, and you
// always see in the command which one it will touch.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { ENVIRONMENTS, liveFile } from "./database-url.ts";

const [environment = "", script = "", ...rest] = process.argv.slice(2);
const file = join(import.meta.dirname, `${script}.ts`);
if (!ENVIRONMENTS.includes(environment) || !/^[a-z-]+$/.test(script) || !existsSync(file)) {
  console.error(`Usage: npm run on -- ${ENVIRONMENTS.join("|")} <name of a file in scripts/, without .ts> [...]`);
  process.exit(1);
}
const root = join(import.meta.dirname, "..");
const read = (name: string) => (existsSync(join(root, name)) ? parseEnv(readFileSync(join(root, name), "utf8")) : {});
console.log(`--- ${environment} ---`);
const result = spawnSync(process.execPath, [file, ...rest], {
  stdio: "inherit",
  env: { ...process.env, ...read(".env"), ...read(liveFile(environment)), LIVE_ENVIRONMENT: environment },
});
process.exitCode = result.status ?? 1;
