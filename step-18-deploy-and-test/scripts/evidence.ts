// The results of the checks on staging, and the exact server code they belong to.
//
// verification/staging.json is committed. The pipeline reads it before a production release
// (scripts/gate.ts), so a release without results, or with results of other code, can't happen
// by accident.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const file = join(root, "verification", "staging.json");

// Everything that decides how the deployed server behaves. Notes, tests and scripts don't.
const SERVER_CODE = ["src", "widgets", "db/migrations", "migrations", "cloudflare.config.ts", "vite.config.ts", "package-lock.json"];

export type Evidence = {
  // The commit that staging ran, and the fingerprint of its server code.
  commit: string;
  serverCode: string;
  isolation?: { attempts: number; leaks: number; at: string };
  oracle?: { matched: number; of: number; at: string };
  browser?: { passed: number; of: number; at: string };
  evals?: { passed: number; of: number; at: string };
};

// Git's own checksums of those files in one commit, so Windows line endings make no difference.
export function serverCodeOf(commit: string): string {
  const { status, stdout, stderr } = spawnSync("git", ["ls-tree", commit, "--", ...SERVER_CODE], { cwd: root, encoding: "utf8" });
  const lines = stdout.trim().split("\n");
  if (status !== 0 || lines.length !== SERVER_CODE.length) throw new Error(`Commit ${commit} doesn't hold all of the server code. ${stderr.trim()}`);
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

export const readEvidence = (): Evidence | null => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Evidence) : null);
export const writeEvidence = (evidence: Evidence): void => writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`);

// The commit staging runs now, read from Cloudflare: release.ts writes it into each deploy.
function stagingCommit(): string {
  const program = join(root, "node_modules", "cf", "bin", "cf");
  const { status, stdout, stderr } = spawnSync(process.execPath, [program, "workers", "versions", "list", "--worker", "learn-mcp-step-18-staging"], { cwd: root, encoding: "utf8" });
  if (status !== 0) throw new Error(`Could not ask Cloudflare what staging runs: ${stderr.trim().slice(0, 300)}`);
  const versions = JSON.parse(stdout) as { number: number; annotations?: Record<string, string> }[];
  const message = versions.sort((a, b) => b.number - a.number)[0]?.annotations?.["workers/message"] ?? "";
  const commit = /^commit ([0-9a-f]{7,40})$/.exec(message)?.[1];
  if (!commit) throw new Error(`Staging runs "${message}". Results only count for a committed version: commit, push, and let the pipeline deploy it.`);
  return commit;
}

// Adds one result. Results of older server code are dropped, because they prove nothing about this one.
export function record(result: Pick<Evidence, "isolation" | "oracle" | "browser" | "evals">): void {
  if (process.env.LIVE_ENVIRONMENT !== "staging") return console.log("Not recorded: only results from staging count for a release.");
  const commit = stagingCommit();
  const serverCode = serverCodeOf(commit);
  const before = readEvidence();
  writeEvidence({ ...(before?.serverCode === serverCode ? before : {}), commit, serverCode, ...result });
  console.log(`Recorded in verification/staging.json for commit ${commit}.`);
}
