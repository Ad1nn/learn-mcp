// Asks the live server the questions of verification/oracle.json as the two test users, and compares
// each answer with the one worked out by hand. It changes nothing on the server. A result
// from staging is recorded for the release gate.
//
//   npm run on -- staging compare-oracle
//
// It needs LIVE_MCP_URL and a fresh token for each user (npm run on -- staging sign-in first).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { record } from "./evidence.ts";
import { callLiveTool } from "./live-mcp.ts";
import { matches, pick, type OracleCase } from "./oracle-check.ts";

const { cases } = JSON.parse(readFileSync(join(import.meta.dirname, "..", "verification", "oracle.json"), "utf8")) as { cases: OracleCase[] };
const empty = cases.filter((c) => c.answer === null).map((c) => c.id);
if (empty.length > 0) {
  // Said before any call, so nobody copies the server's answer into the oracle.
  console.error(`No answer worked out yet for: ${empty.join(", ")}. Fill in verification/oracle.json first. Nothing was asked.`);
  process.exit(1);
}

let wrong = 0;
for (const { id, as, tool, args, pick: path, answer } of cases) {
  const result = await callLiveTool(as, tool, args);
  // "error" is for a question the server should refuse: the answer is then its whole message.
  const refusal = path === "error";
  const given = refusal ? result.content?.[0]?.text : pick(result.structuredContent, path);
  const ok = Boolean(result.isError) === refusal && matches(given, answer!);
  if (!ok) wrong++;
  console.log(`${ok ? "match   " : "MISMATCH"} ${id}. ${tool} as ${as}: oracle ${JSON.stringify(answer)}, server ${result.isError && !refusal ? "an error" : JSON.stringify(given)}`);
}
console.log(`${cases.length - wrong} of ${cases.length} match.`);
record({ oracle: { matched: cases.length - wrong, of: cases.length, at: new Date().toISOString() } });
if (wrong > 0) {
  console.log("Decide first whether the oracle or the code is wrong. Don't change either before that.");
  process.exitCode = 1;
}
