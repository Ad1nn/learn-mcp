import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// This step has one live server and no staging (NOTES.md says why).
export const ENVIRONMENTS: readonly string[] = ["production"];
export const liveFile = (environment: string) => `.env.live-${environment}`;
// The variables that exist once per environment. scripts/on.ts sets LIVE_ENVIRONMENT.
const LIVE_VARIABLES = ["OWNER_URL", "ENTERPRISE_OWNER_URL", "CONNECTOR_URL", "ENTERPRISE_CONNECTOR_URL", "LIVE_MCP_URL", "LIVE_TOKEN_FIRST", "LIVE_TOKEN_SECOND"];

// The environment a script works on, or a clear stop.
export function liveEnvironment(): string {
  const environment = process.env.LIVE_ENVIRONMENT ?? "";
  if (!ENVIRONMENTS.includes(environment)) throw new Error("Say which environment: npm run on -- production <script>");
  return environment;
}

// Every script finds its database here, by the NAME of a variable in .env, so no password is
// ever typed on a command line, where the terminal would keep it in its history.

export function databaseUrl(variable: string): URL {
  const given = process.env[variable];
  if (!given) throw new Error(`${variable} is not set. Add it to ${LIVE_VARIABLES.includes(variable) ? "the .env.live- file of the environment, and use npm run on" : ".env"} (never to a committed file).`);
  const url = new URL(given);
  // Neon's console gives a POOLED address (its host ends in "-pooler"). Migrations need a
  // connection of their own, and Hyperdrive is a pool already, so both want the direct one:
  // the same host without "-pooler".
  url.hostname = url.hostname.replace("-pooler.", ".");
  // Check the certificate AND the host name, whatever the pasted string says. The one exception
  // is a database on this same machine, as in the GitHub check, which has no certificate.
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  url.searchParams.set("sslmode", local ? "disable" : "verify-full");
  // Neon's strings may also ask for channel binding, which the tools here don't need.
  url.searchParams.delete("channel_binding");
  return url;
}

// The port counts too: two servers on one machine differ only there, as in the GitHub check. An
// address without a port means 5432.
export function sameDatabase(a: URL, b: URL): boolean {
  return a.hostname === b.hostname && (a.port || "5432") === (b.port || "5432") && a.pathname === b.pathname;
}

// Fills in one line of .env, or of the environment's own file, leaving the rest as it is.
export function saveToEnvFile(variable: string, value: string): void {
  const file = join(import.meta.dirname, "..", LIVE_VARIABLES.includes(variable) ? liveFile(liveEnvironment()) : ".env");
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith(`${variable}=`));
  const line = `${variable}="${value}"`;
  if (at === -1) lines.push(line);
  else lines[at] = line;
  writeFileSync(file, lines.join("\n"));
}
