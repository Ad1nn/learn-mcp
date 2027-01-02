import { tracing } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";

// Everything this server tells its operators. Every log line is one JSON object, so that Workers
// Logs can filter and count by its fields, and each piece of work gets a span in the trace.
// OBSERVABILITY.md says where to look.
//
// Never in a log line or a span: what was in a call or an answer, names, emails, amounts, tokens,
// or the TEXT of an error. A Postgres message can quote a value from a row, and logs are read by
// more people than one company's data should be.

type Fields = Record<string, string | number | boolean | undefined>;

// What belongs to the work going on right now. It follows the code through every await, so no
// function has to pass it on, and two requests at the same time never see each other's.
type Work = { requestId: string; problem?: string };
const current = new AsyncLocalStorage<Work>();

// One ID for a request and everything it sets off. The tenant envelope (tenant.ts) carries it
// into queues and Workflows, so one search finds the call and the background work behind it.
export function withRequest<T>(requestId: string, work: () => T): T {
  return current.run({ requestId }, work);
}
export const currentRequestId = (): string | undefined => current.getStore()?.requestId;

export function log(kind: string, fields: Fields): void {
  console.log(JSON.stringify({ kind, requestId: currentRequestId(), ...fields }));
}

// Something went wrong that somebody may have to look at.
export function logProblem(what: string, error?: unknown, fields: Fields = {}): void {
  const errorType = error === undefined ? undefined : errorCode(error);
  const store = current.getStore();
  if (store && errorType) store.problem = errorType;
  console.error(JSON.stringify({ kind: "problem", requestId: store?.requestId, what, errorType, ...fields }));
}

// What we may write down about an error: its code, such as 23505 (duplicate) or 42501 (not
// allowed), or else the name of its class.
export function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  return "code" in error && typeof error.code === "string" ? error.code : error.name;
}

// Runs one tool call and tells how it went. A tool answers politely when the database is down, so
// its answer alone looks like any other refusal. The problem it logged on the way tells them apart.
export async function observeTool<T>(
  fields: { tool: string; orgId: string; userId: string; app: string }, work: () => Promise<T>,
  resultOf: (answer: T) => ToolResult, done: (result: ToolResult, durationMs: number) => void,
): Promise<T> {
  const store: Work = { requestId: currentRequestId() ?? crypto.randomUUID() };
  return current.run(store, () => tracing.enterSpan(`tool ${fields.tool}`, async (span) => {
    const started = Date.now();
    let result: ToolResult = "failed";
    try {
      const answer = await work();
      result = resultOf(answer);
      if (result === "refused" && store.problem) result = "failed";
      return answer;
    } catch (error) {
      store.problem ??= errorCode(error);
      throw error;
    } finally {
      const durationMs = Date.now() - started;
      // A problem in a call that worked, such as an unreachable cache, has its own line.
      const errorType = result === "failed" ? store.problem : undefined;
      span.setAttributes({ requestId: store.requestId, tool: fields.tool, result, ...(errorType && { errorType }) });
      log("tool_call", { ...fields, result, errorType, durationMs });
      done(result, durationMs);
    }
  }));
}
// ok; asked: the person must confirm first; refused: the caller can fix it; failed: our side.
export type ToolResult = "ok" | "asked" | "refused" | "failed";

// One queue message or one Workflow step, from its start to its end. work gives back how it ended.
export function observeJob<T>(kind: "queue_message" | "workflow_step", name: string, fields: Fields & { requestId: string }, work: () => Promise<T>,
  outcomeOf: (value: T) => string = () => "ok"): Promise<T> {
  return withRequest(fields.requestId, () => traced(`${kind} ${name}`, { requestId: fields.requestId }, async () => {
    const started = Date.now();
    let outcome = "failed";
    try {
      const value = await work();
      outcome = outcomeOf(value);
      return value;
    } finally {
      log(kind, { name, ...fields, outcome, durationMs: Date.now() - started });
    }
  }));
}

// A span around one piece of work, such as "db.connect". It ends when the work does.
export function traced<T>(name: string, attributes: Fields, work: () => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, (span) => {
    span.setAttributes(attributes);
    return work();
  });
}
