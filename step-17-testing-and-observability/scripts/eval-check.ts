// Decides whether the model chose well. Its own file, so that test/eval-check.test.ts can check it
// without calling Claude.

export type EvalCase = { id: number; who: string; prompt: string; tool: string | null; args: Record<string, unknown>; widget: string | null; why?: string };
export type Choice = { tool: string; args: Record<string, unknown> };

const normal = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : value);

// Whether given holds everything that is wanted. "*" accepts any value, and extra ones are fine.
export function holds(given: unknown, wanted: unknown): boolean {
  if (wanted === "*") return given !== undefined && given !== null && given !== "";
  if (Array.isArray(wanted)) {
    // The order of the products in an order doesn't matter, but a product too many does.
    return Array.isArray(given) && given.length === wanted.length && wanted.every((w) => given.some((g) => holds(g, w)));
  }
  if (typeof wanted === "object" && wanted !== null) {
    return typeof given === "object" && given !== null &&
      Object.entries(wanted).every(([key, value]) => holds((given as Record<string, unknown>)[key], value));
  }
  return normal(given) === normal(wanted);
}

// Null: the model did well. Otherwise what was wrong. Only its FIRST call counts.
export function problemWith({ tool, args }: EvalCase, choices: Choice[]): string | null {
  const first = choices[0];
  if (tool === null) return first ? `called ${first.tool}, and no tool was needed` : null;
  if (!first) return "called no tool";
  if (first.tool !== tool) return `called ${first.tool}`;
  const wrong = Object.keys(args).filter((key) => !holds(first.args[key], args[key]));
  return wrong.length > 0 ? `wrong or missing: ${wrong.join(", ")}` : null;
}
