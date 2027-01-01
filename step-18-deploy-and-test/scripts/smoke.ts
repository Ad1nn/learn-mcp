// A short check right after a deploy: is the server up, and does it still ask who you are? It
// signs in as nobody and changes nothing.
//
//   node scripts/smoke.ts staging
import { ENVIRONMENTS } from "./database-url.ts";

const environment = process.argv[2] ?? "";
if (!ENVIRONMENTS.includes(environment)) throw new Error(`Usage: node scripts/smoke.ts ${ENVIRONMENTS.join("|")}`);
const origin = `https://learn-mcp-step-18${environment === "staging" ? "-staging" : ""}.farooqbutt321123.workers.dev`;

const get = (path: string, init?: RequestInit) => fetch(origin + path, { ...init, redirect: "manual", signal: AbortSignal.timeout(20_000) });
const CHECKS: [string, () => Promise<boolean>][] = [
  ["a call without a token is refused, and told where to sign in", async () => {
    const response = await get("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    return response.status === 401 && (response.headers.get("WWW-Authenticate") ?? "").includes(origin);
  }],
  ["a call with a made-up token is refused", async () => (await get("/mcp", { method: "POST", headers: { Authorization: "Bearer made-up", "Content-Type": "application/json" }, body: "{}" })).status === 401],
  ["the sign-in description names this address", async () => {
    const response = await get("/.well-known/oauth-protected-resource/mcp");
    return response.ok && ((await response.json()) as { resource?: string }).resource === `${origin}/mcp`;
  }],
  ["the sign-in page opens", async () => (await get("/sign-in")).ok],
  // Better Auth reads its database here, so this also proves D1 and the secrets are in place.
  ["nobody is signed in", async () => {
    const response = await get("/api/auth/get-session");
    return response.ok && (await response.json()) === null;
  }],
];

let failed = 0;
for (const [name, check] of CHECKS) {
  // A new version takes a few seconds to reach every place, so a failure gets more tries.
  let ok = false;
  for (let attempt = 0; attempt < 6 && !ok; attempt++) {
    if (attempt > 0) await new Promise((later) => setTimeout(later, 5_000));
    ok = await check().catch(() => false);
  }
  console.log(`${ok ? "ok    " : "FAILED"} ${name}`);
  if (!ok) failed++;
}
if (failed > 0) process.exitCode = 1;
