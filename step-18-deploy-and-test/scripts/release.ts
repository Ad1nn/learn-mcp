// Deploys one environment. The GitHub pipeline runs it, and so do you for a first try:
//
//   npm run release -- staging               build and deploy
//   npm run release -- staging --prebuilt    deploy exactly what "cf build" left behind
//   npm run release -- staging --dry-run     stop before anything is uploaded
//   npm run release -- production --share=10   only 10% of the requests get the new version
//
// The first deploy of an environment also makes its two secrets: long random values that go
// straight to Cloudflare and are never shown or kept. Later deploys leave them as they are.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENVIRONMENTS } from "./database-url.ts";

const SECRETS = ["BETTER_AUTH_SECRET", "CONFIRMATION_SECRET"];
const [environment = "", ...options] = process.argv.slice(2);
const given = options.find((o) => o.startsWith("--share="));
const share = given === undefined ? 100 : Number(given.slice("--share=".length));
if (!ENVIRONMENTS.includes(environment) || options.some((o) => o !== "--prebuilt" && o !== "--dry-run" && o !== given) || !Number.isInteger(share) || share < 1 || share > 100) {
  console.error(`Usage: npm run release -- ${ENVIRONMENTS.join("|")} [--prebuilt] [--dry-run] [--share=<1-100>]`);
  process.exit(1);
}
const worker = environment === "staging" ? "learn-mcp-step-18-staging" : "learn-mcp-step-18";
const root = join(import.meta.dirname, "..");
const program = join(root, "node_modules", "cf", "bin", "cf");
const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout?.trim() ?? "";

// Which of the secrets the Worker still needs. "It does not exist yet" is the only answer that
// means all of them. Any other problem stops the release: new secrets for a server that has some
// would sign everybody out.
function missingSecrets(): string[] {
  const { status, stdout, stderr } = spawnSync(process.execPath, [program, "workers", "secrets", "list", "--worker", worker], { cwd: root, encoding: "utf8" });
  if (status === 0) {
    const names = (JSON.parse(stdout) as { name: string }[]).map((s) => s.name);
    return SECRETS.filter((name) => !names.includes(name));
  }
  if ((stdout + stderr).includes('"code":10007')) return SECRETS;
  throw new Error(`Could not read which secrets ${worker} has, so nothing was deployed: ${stderr.trim().slice(0, 300)}`);
}

const missing = missingSecrets();
if (share < 100 && missing.length > 0) throw new Error("The first release has no earlier version to share the requests with. Leave --share out.");
const folder = mkdtempSync(join(tmpdir(), "release-"));
try {
  const secrets = join(folder, "secrets.json");
  if (missing.length > 0) {
    writeFileSync(secrets, JSON.stringify(Object.fromEntries(missing.map((name) => [name, randomBytes(32).toString("base64url")]))), { mode: 0o600 });
    console.log(`Making new values for: ${missing.join(", ")}`);
  }
  // Says in Cloudflare which commit is running. A deploy with unsaved changes says so.
  const commit = git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain", "--", ".") ? " with uncommitted changes" : "");
  const result = spawnSync(process.execPath, [
    // "versions create" uploads the code without giving it any requests. It changes no queue,
    // schedule or Durable Object class, so a release that does must go out to everybody at once.
    program, ...(share < 100 ? ["workers", "versions", "create"] : ["deploy", "--no-provision"]), "--mode", environment, "--message", `commit ${commit}`,
    // --no-provision: a missing database must stop the deploy, not be replaced by a new, empty one.
    ...(missing.length > 0 ? ["--secrets-file", secrets] : []), ...options.filter((o) => o !== given),
  ], { cwd: root, stdio: "inherit" });
  process.exitCode = result.status ?? 1;
  if (result.status === 0 && share < 100 && !options.includes("--dry-run")) {
    process.exitCode = spawnSync(process.execPath, [join(root, "scripts", "traffic.ts"), environment, "split", String(share)], { cwd: root, stdio: "inherit" }).status ?? 1;
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
