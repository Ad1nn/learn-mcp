// Records the result of a check that a person did on staging.
//
//   npm run on -- staging record-check browser 4 4     4 of 4 widgets were right
//   npm run on -- staging record-check evals 29 30
import { record } from "./evidence.ts";

const [kind, passed, of] = process.argv.slice(2);
const result = { passed: Number(passed), of: Number(of), at: new Date().toISOString() };
if ((kind !== "browser" && kind !== "evals") || !Number.isInteger(result.passed) || !Number.isInteger(result.of) || result.passed < 0 || result.of < result.passed) {
  console.error("Usage: npm run on -- staging record-check browser|evals <passed> <of>");
  process.exit(1);
}
record({ [kind]: result });
