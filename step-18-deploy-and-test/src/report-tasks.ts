import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY, ProtocolError, ProtocolErrorCode,
  type CallToolResult, type ClientCapabilities, type McpServer, type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { logProblem, traced } from "./observe";
import { showsForms } from "./confirm";
import { forTenant } from "./db";
import { describe, instanceState, startRun, thisMonth, withRealState } from "./report-runs";
import { CONFIRMATION_EVENT, MONTHS_WITHOUT_ASKING, type Confirmation } from "./report-workflow";
import { cancelReport, monthsIn, readTask, type Period, type TaskRow } from "./reports";
import { needScope } from "./scopes";
import { tenantEnvelope, toolError, type TenantContext } from "./tenant";
import { refuseIfTooManyWrites } from "./user-state";
import { periodName } from "./widget-data";

// Sales reports as MCP tasks (https://modelcontextprotocol.io/extensions/tasks/overview).
// generate_sales_report answers at once with a task. The app then asks tasks/get how it goes,
// answers its question with tasks/update and stops it with tasks/cancel. No model is involved
// in those three: the app calls them by itself.
//
// The task ID is the Workflow run's ID. Nothing about a task is kept in this Worker's memory, so
// any copy of it can answer. The SDK has no helper for this extension's 2026-07-28 version yet,
// so the messages are written out here.

const TASKS = "io.modelcontextprotocol/tasks";
const MAX_MONTHS = 36;
const POLL_EVERY_MS = 3_000;
// The question's name inside the task. A task asks it at most once.
const CONFIRM = "confirm-big-report";

const taskIdSchema = z.object({ taskId: z.string().max(200) });
// What an app sends back for an elicitation form.
const formAnswerSchema = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: z.record(z.string(), z.unknown()).nullish() });
const monthSchema = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);

export function registerReportTasks(server: McpServer, ctx: TenantContext): void {
  server.server.registerCapabilities({ extensions: { [TASKS]: {} } });

  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a sales report",
      description:
        `Build the sales report of the signed-in user's company for a range of whole months, up to ${MAX_MONTHS}: totals by month, product and ` +
        "customer. Use it when the user asks for a report over a year or another period that can be approved and published. For a quick number use " +
        "get_sales_summary. It runs in the background as a task: tell the user it has started, and the numbers arrive when it is done. A report over " +
        `more than ${MONTHS_WITHOUT_ASKING} months first asks the user to confirm. The finished report is not published until a company admin approves it. ` +
        "Calling this again for the same months while the user's own report is still going on is safe: it returns that same one.",
      inputSchema: z.strictObject({
        from: monthSchema.describe("The first month, as YYYY-MM, such as 2025-07"),
        to: monthSchema.describe("The last month, as YYYY-MM, included. The current month gives a report up to today. For the year 2026 use 2026-01 and 2026-12."),
      }),
      // No outputSchema: the SDK would refuse the task answer, which has no structuredContent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (period, request) => {
      const limited = await refuseIfTooManyWrites(ctx);
      if (limited) return limited;
      const months = monthsIn(period);
      if (months < 1) return toolError(`The last month (${period.to}) is before the first (${period.from}). Swap them.`);
      if (months > MAX_MONTHS) return toolError(`That is ${months} months, and a report covers at most ${MAX_MONTHS}. Ask for a shorter period.`);
      if (period.from > thisMonth()) return toolError(`${period.from} is in the future, so there are no sales to report.`);
      const app = capabilitiesOf(request);
      if (months > MONTHS_WITHOUT_ASKING && !(app.tasks && app.forms)) {
        return toolError(
          `A report over more than ${MONTHS_WITHOUT_ASKING} months must ask the user to confirm while it runs, and this app can't show that question. ` +
          `Nothing was started. Offer a report over at most ${MONTHS_WITHOUT_ASKING} months, or several shorter ones.`);
      }
      try {
        const { runId, isNew } = await startRun(ctx, period);
        // An app that doesn't know tasks gets a normal answer, and get_report_status for the rest.
        if (!app.tasks) return withoutTasks(runId, period, isNew);
        const task = await forTenant(ctx, (db) => readTask(db, ctx, runId));
        if (!task) throw new Error("The report was saved but can't be read");
        // The SDK passes "task" on as it is, but its type for a tool's answer doesn't know it.
        return { resultType: "task", ...taskFields(task) } as unknown as CallToolResult;
      } catch (error) {
        logProblem("generate_sales_report failed", error);
        return toolError("The report could not be started just now. Call generate_sales_report again in a few seconds with the same months: it will not build the report twice.");
      }
    },
  );

  // The person comes from the token on EACH of these requests, and index.ts has just checked that
  // they are still in the company. A task ID alone opens nothing.
  server.server.setRequestHandler("tasks/get", { params: taskIdSchema }, ({ taskId }) =>
    answering("tasks/get", async () => ({ resultType: "complete", ...(await detailedTask(await ownTask(ctx, taskId))) })));

  server.server.setRequestHandler("tasks/update", { params: taskIdSchema }, ({ taskId }, request) =>
    answering("tasks/update", async () => {
      needScope(request, "tasks/update");
      const { status } = await ownTask(ctx, taskId);
      // The SDK takes inputResponses out of the params and puts them here. An entry that isn't a
      // plain answer it leaves out, and names in the second list.
      const { inputResponses, droppedInputResponseKeys } = request.mcpReq;
      const response = droppedInputResponseKeys?.includes(CONFIRM) ? "not an answer" : inputResponses?.[CONFIRM];
      // Answers to questions that aren't open are ignored, as the extension asks.
      if (response === undefined || status.status !== "waiting_for_confirmation") return { resultType: "complete" };
      const answer = formAnswerSchema.safeParse(response);
      if (!answer.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `The answer to ${CONFIRM} is not an elicitation result`);
      // Only an accepted form with the box ticked is a yes.
      const payload: Confirmation = { answeredBy: tenantEnvelope(ctx), goOn: answer.data.action === "accept" && answer.data.content?.confirm === true };
      // The Workflow checks once more who answered, and moves the task on. If it isn't waiting yet, Cloudflare keeps the event for it.
      await traced("workflow.send_event", { runId: status.runId }, async () => (await env.SALES_REPORTS.get(status.runId)).sendEvent({ type: CONFIRMATION_EVENT, payload }));
      return { resultType: "complete" };
    }));

  // Not under the rate limit: stopping work must always be possible.
  server.server.setRequestHandler("tasks/cancel", { params: taskIdSchema }, ({ taskId }, request) =>
    answering("tasks/cancel", async () => {
      needScope(request, "tasks/cancel");
      const { runId } = (await ownTask(ctx, taskId)).status;
      // The database first. If stopping the run fails, the run finds its report cancelled and can't finish it.
      await forTenant(ctx, (db) => cancelReport(db, ctx, runId), "write");
      const after = await ownTask(ctx, taskId);
      // A report that was finished already stays, and so does its run, which waits for the approval.
      if (after.status.status !== "cancelled") return { resultType: "complete" };
      const state = await instanceState(runId);
      if (state === "unknown") throw new Error("The run's state could not be read");
      if (state === "alive") {
        await (await env.SALES_REPORTS.get(runId)).terminate().catch(async (error: unknown) => {
          // It may have ended by itself in this very moment.
          if ((await instanceState(runId)) === "alive") throw error;
        });
      }
      return { resultType: "complete" };
    }));
}

// ------------------------------------------------------------- a report as a task

// The same error for a task of another company, a colleague's, and one that doesn't exist.
async function ownTask(ctx: TenantContext, taskId: string): Promise<TaskRow> {
  const isId = z.uuid().safeParse(taskId).success;
  const task = isId ? await forTenant(ctx, (db) => readTask(db, ctx, taskId)) : null;
  if (!task) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
  return task;
}

type TaskState = "working" | "input_required" | "completed" | "failed" | "cancelled";

function taskState({ status, report }: TaskRow["status"]): TaskState {
  if (status === "cancelled") return "cancelled";
  if (status === "waiting_for_confirmation") return "input_required";
  // The task is done once the numbers are ready, and a finished task may never change again. So
  // what happens to the report later (published, refused, expired) leaves it completed.
  if (report) return "completed";
  return status === "failed" ? "failed" : "working";
}

function taskFields({ status, updatedAt }: TaskRow) {
  const { step, progress, reason } = status;
  return {
    taskId: status.runId,
    status: taskState(status),
    statusMessage: reason ?? (progress.total ? `${step} (${progress.done} of ${progress.total} steps done)` : step),
    createdAt: status.startedAt,
    lastUpdatedAt: updatedAt,
    // The report stays in our database, so its task never expires.
    ttlMs: null,
    pollIntervalMs: POLL_EVERY_MS,
  };
}

// The answer to tasks/get: the task, plus what belongs to its state.
async function detailedTask(row: TaskRow) {
  const task = { ...row, status: await withRealState(row.status) };
  const fields = taskFields(task);
  switch (fields.status) {
    case "input_required":
      return { ...fields, inputRequests: { [CONFIRM]: question(task) } };
    case "completed": {
      // Exactly what a tools/call would have returned.
      const result: CallToolResult = { content: [{ type: "text", text: describe(task.status) }], structuredContent: task.status };
      return { ...fields, result };
    }
    case "failed":
      return { ...fields, error: { code: ProtocolErrorCode.InternalError, message: fields.statusMessage } };
    default:
      return fields;
  }
}

function question({ status, orders }: TaskRow) {
  const months = monthsIn(status);
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: `This report covers ${months} months (${periodName(status)}) and ${orders ?? "an unknown number of"} orders. Build it?`,
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: `Yes, build the ${months}-month report`, description: "Leave this empty to cancel the report.", default: false } },
        required: ["confirm"],
      },
    },
  };
}

// ------------------------------------------------------------------------ small parts

// Each request says what the app can do. An app may use tasks for one call and not for the next.
function capabilitiesOf(request: ServerContext): { tasks: boolean; forms: boolean } {
  const capabilities = (request.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  return { tasks: capabilities?.extensions?.[TASKS] !== undefined, forms: showsForms(request) };
}

function withoutTasks(runId: string, period: Period, isNew: boolean): CallToolResult {
  return {
    content: [{ type: "text", text: `The ${periodName(period)} report ${isNew ? "is being built" : "was already started and goes on"} in the background, usually for less than a minute. Use get_report_status with run ID ${runId} to see how far it is.` }],
    structuredContent: { runId, outcome: isNew ? "started" : "already_started" },
  };
}

// Lets "Task not found" through, and hides everything else behind a plain error the app may retry.
async function answering<T>(method: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    logProblem(`${method} failed`, error);
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The server could not answer just now. Try again in a few seconds.");
  }
}
