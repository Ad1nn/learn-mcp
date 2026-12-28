import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { splitIntoRules, type PolicyDocument } from "../src/policies.ts";

// The two sample sets of policies, in policies/<set>/.
export const POLICY_SETS = ["retailer", "small"] as const;
export type PolicySet = (typeof POLICY_SETS)[number];

export function readPolicies(set: PolicySet): PolicyDocument[] {
  const folder = join(import.meta.dirname, "..", "policies", set);
  return readdirSync(folder).filter((file) => file.endsWith(".md")).sort().map((file) => {
    const text = readFileSync(join(folder, file), "utf8");
    return { file, title: /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? file, rules: splitIntoRules(text) };
  });
}
