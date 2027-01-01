import type { Evidence } from "./evidence.ts";

// Step 17 got 29 of 30. A release may not be worse than that.
export const LEAST_EVALS = 29 / 30;

export function judge(evidence: Evidence | null, serverCode: string): { state: "ready" | "waiting" | "blocked"; reasons: string[] } {
  if (!evidence) return { state: "waiting", reasons: ["There are no results in verification/staging.json yet."] };
  if (evidence.serverCode !== serverCode) {
    return { state: "waiting", reasons: [`The results belong to commit ${evidence.commit}. The server code has changed since, so staging has to be checked again.`] };
  }
  const { isolation, oracle, browser, evals } = evidence;
  const missing = Object.entries({ isolation, oracle, browser, evals }).filter(([, result]) => !result).map(([name]) => `No result yet: ${name}.`);
  const bad: string[] = [];
  // Nothing tried proves nothing, so zero attempts is as bad as a leak.
  if (isolation && (isolation.leaks > 0 || isolation.attempts === 0)) bad.push(`Company isolation: ${isolation.leaks} leak(s) in ${isolation.attempts} attempts.`);
  if (oracle && (oracle.matched !== oracle.of || oracle.of === 0)) bad.push(`Business answers: ${oracle.matched} of ${oracle.of} match.`);
  if (browser && (browser.passed !== browser.of || browser.of === 0)) bad.push(`Browser: ${browser.passed} of ${browser.of} passed.`);
  if (evals && (evals.of < 30 || evals.passed / evals.of < LEAST_EVALS)) bad.push(`Evals: ${evals.passed} of ${evals.of}. At least 29 of 30 are needed.`);
  // A bad result counts even while others are missing.
  if (bad.length > 0) return { state: "blocked", reasons: [...bad, ...missing] };
  if (missing.length > 0) return { state: "waiting", reasons: missing };
  return { state: "ready", reasons: ["All four checks on staging passed for this server code. A person decides now."] };
}
