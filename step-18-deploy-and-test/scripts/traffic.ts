// Shows or changes which version of an environment answers the requests.
//
//   npm run traffic -- production show
//   npm run traffic -- production split 50    the newest version gets half of the requests
//   npm run traffic -- production split 100   ... and now all of them
//   npm run traffic -- production back        ROLLBACK: everybody gets the version from before
//
// It moves requests between versions that are already at Cloudflare. It uploads nothing, and it
// doesn't touch a database, a queue or a secret.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ENVIRONMENTS } from "./database-url.ts";
import { back, split, type Deployment, type Share } from "./traffic-rules.ts";

const [environment = "", action = "", amount] = process.argv.slice(2);
if (!ENVIRONMENTS.includes(environment) || !["show", "split", "back"].includes(action) || (action === "split") !== (amount !== undefined)) {
  console.error(`Usage: npm run traffic -- ${ENVIRONMENTS.join("|")} show | split <1-100> | back`);
  process.exit(1);
}
const worker = environment === "staging" ? "learn-mcp-step-18-staging" : "learn-mcp-step-18";
const root = join(import.meta.dirname, "..");

function cf(...args: string[]): string {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, "node_modules", "cf", "bin", "cf"), "workers", ...args, "--worker", worker], { cwd: root, encoding: "utf8" });
  if (status !== 0) throw new Error(`Cloudflare refused: ${stderr.trim().slice(0, 400)}`);
  return stdout;
}

type Version = { id: string; number: number; annotations?: Record<string, string> };
const versions = (JSON.parse(cf("versions", "list")) as Version[]).sort((a, b) => b.number - a.number);
const newest = versions[0];
if (!newest) throw new Error(`${worker} has no versions yet.`);

function show(shares: Share[]): void {
  for (const { version_id: id, percentage } of shares) {
    const version = versions.find((v) => v.id === id);
    console.log(`${String(percentage).padStart(3)}%  version ${version?.number ?? "?"}  ${version?.annotations?.["workers/message"] ?? id}`);
  }
}
const deployments = () => (JSON.parse(cf("deployments", "list")) as { deployments: Deployment[] }).deployments;

const before = deployments();
console.log(`Now on ${environment}:`);
show(before[0]?.versions ?? []);
if (action !== "show") {
  const wanted = action === "back" ? back(newest.id, before) : split(newest.id, before, Number(amount));
  cf("deployments", "create", "--strategy", "percentage", "--versions", JSON.stringify(wanted));
  console.log("Changed to:");
  show(deployments()[0]?.versions ?? []);
}
