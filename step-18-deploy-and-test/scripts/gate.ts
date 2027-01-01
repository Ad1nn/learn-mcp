// The last automatic check before production. It reads the results of the checks on staging.
//
//   ready      every result is there, for exactly this server code, and good enough
//   waiting    a result is missing, or belongs to older code: check staging first
//   blocked    a result is there and is bad. This one fails the run.
//
// "ready" doesn't release anything: a person still has to approve.
import { appendFileSync } from "node:fs";
import { judge } from "./gate-rules.ts";
import { readEvidence, serverCodeOf } from "./evidence.ts";

const { state, reasons } = judge(readEvidence(), serverCodeOf("HEAD"));
const text = [`Release gate: ${state}`, ...reasons.map((reason) => `- ${reason}`)].join("\n");
console.log(text);
// GitHub shows the first on the page of the run. The second lets the production job read the state.
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `state=${state}\n`);
if (state === "blocked") process.exitCode = 1;
