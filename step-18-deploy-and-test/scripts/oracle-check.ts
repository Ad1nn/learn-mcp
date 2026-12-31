// Compares one live answer with the answer Adan worked out. Its own file, so that
// test/eval-check.test.ts can test it without a live server.

export type Answer = string | number | string[] | number[];
export type OracleCase = { id: number; as: "first" | "second"; tool: string; args: Record<string, unknown>; pick: string; answer: Answer | null };

// "rows.*.label" gives every row's label, and "total.revenue" one number. undefined: it isn't there.
export function pick(value: unknown, path: string): unknown {
  const [key, ...rest] = path.split(".");
  if (!key) return value;
  if (key === "*") return Array.isArray(value) ? value.map((item) => pick(item, rest.join("."))) : undefined;
  if (typeof value !== "object" || value === null) return undefined;
  return pick((value as Record<string, unknown>)[key], rest.join("."));
}

// Texts must be the same, lists also in the same order, and numbers the same to two decimals.
export function matches(given: unknown, answer: Answer): boolean {
  if (Array.isArray(answer)) return Array.isArray(given) && given.length === answer.length && answer.every((a, i) => matches(given[i], a));
  if (typeof answer === "number") return typeof given === "number" && Math.abs(given - answer) < 0.005;
  return given === answer;
}
