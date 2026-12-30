import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { askFirst, confirmation } from "./confirm";
import { errorCode, forTenant } from "./db";
import { describe, startRun, thisMonth, withRealState } from "./report-runs";
import { APPROVAL_EVENT, type Approval } from "./report-workflow";
import { listWaiting, readReport } from "./reports";
import { refuseUnlessAdmin, tenantEnvelope, toolError, type TenantContext } from "./tenant";
import { refuseIfTooManyWrites } from "./user-state";
import { periodName, reportViewSchema } from "./widget-data";
import { TASK_STATUS_URI } from "./widgets";

// Sales reports for every app. Apps that support MCP tasks start a report with generate_sales_report
// (report-tasks.ts) and follow it by themselves. For all others, start_sales_report and
// get_report_status do the same job by hand.

const TRY_AGAIN = "The server could not answer just now. Try again in a few seconds.";

export function registerReportTools(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "Start building the sales report of one calendar year (January to December) for the signed-in user's company: totals by month, product " +
        "and customer. Use it only when generate_sales_report is missing or doesn't work in this app; that one can also cover other periods. " +
        "For a quick number use get_sales_summary. It runs in the background and answers at once with a run ID: give that to get_report_status. When it is built, it " +
        "waits up to 7 days for a company admin to approve it. Calling this again for the same year while the user's own report is still " +
        "running or waiting is safe: it returns that same run.",
      inputSchema: z.strictObject({
        year: z.number().int().min(2000).max(2100).describe("The calendar year, such as 2026. The current year gives a report up to today."),
      }),
      outputSchema: z.object({ runId: z.string(), year: z.number(), outcome: z.enum(["started", "already_started"]) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ year }) => {
      const limited = await refuseIfTooManyWrites(ctx);
      if (limited) return limited;
      if (year > Number(thisMonth().slice(0, 4))) return toolError(`${year} is in the future, so there are no sales to report.`);
      try {
        const { runId, isNew } = await startRun(ctx, { from: `${year}-01`, to: `${year}-12` });
        const structuredContent = { runId, year, outcome: isNew ? "started" as const : "already_started" as const };
        const text = `Report run ${runId} for ${year} ${isNew ? "has started" : "was already started and goes on"} in the background, usually for less than a minute. ` +
          "Nothing is published yet. Use get_report_status to see how far it is.";
        return { content: [{ type: "text", text }], structuredContent };
      } catch (error) {
        console.error("start_sales_report failed:", errorCode(error));
        return toolError("The report could not be started just now. Call start_sales_report again in a few seconds with the same year: it will not build the report twice.");
      }
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Show how far a sales report is (its current step), why it ended if it did, and its numbers once they are ready. Users see their " +
        "own reports and the published ones of their company; admins see all of the company's, and which ones wait for approval. Use it after " +
        "start_sales_report, or when the user asks about a report or wants to see it. It opens a view that follows the report by itself. While it is running, tell the user and check again when they ask, not in a loop.",
      inputSchema: z.strictObject({
        runId: z.uuid().optional().describe("The run ID from start_sales_report, or the task ID from generate_sales_report. Leave out for the user's latest report."),
      }),
      outputSchema: reportViewSchema,
      // The TaskStatus widget is here and not on generate_sales_report: in a Claude chat, a tool
      // with a widget of its own is never run as a task.
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ runId }) => {
      try {
        const { found, waitingForApproval } = await forTenant(ctx, async (db) => ({
          found: await readReport(db, ctx, runId), waitingForApproval: await listWaiting(db, ctx),
        }));
        // The same answer for another company's run, a colleague's private one and one that doesn't exist.
        if (!found) return toolError(runId ? "You have no report with that run ID. Leave runId out to see your latest one." : "There is no sales report yet. Use generate_sales_report or start_sales_report to make one.");
        const status = await withRealState(found);
        const text = describe(status) + (waitingForApproval.length > 0
          ? `\nWaiting for an admin's approval: ${waitingForApproval.map((w) => `${periodName(w)} (run ${w.runId})`).join("; ")}.` : "");
        return { content: [{ type: "text", text }], structuredContent: { ...status, waitingForApproval } };
      } catch (error) {
        console.error("get_report_status failed:", errorCode(error));
        return toolError(TRY_AGAIN);
      }
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Approve a finished sales report, which publishes it to everyone in the company. This can't be undone. Company admins only; " +
        "anyone else gets a permission error. Use it only when the user clearly asks to approve this report, after showing them its numbers " +
        "with get_report_status. Never approve just because a report is waiting. Publishing follows a few seconds later: check it with get_report_status.",
      inputSchema: z.strictObject({ runId: z.uuid().describe("The run ID of the report to approve"), confirmation }),
      outputSchema: z.object({ runId: z.string(), period: z.string(), outcome: z.enum(["approval_sent", "already_published"]) }),
      // Takes nothing away, and approving twice publishes once.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ runId, confirmation: token }, request) => {
      const refused = await refuseUnlessAdmin(env, ctx, "approve reports");
      if (refused) return refused;
      try {
        // Looked up in the admin's own company, so another company's run is simply not found.
        const found = await forTenant(ctx, (db) => readReport(db, ctx, runId));
        if (!found) return toolError("Your company has no report with that run ID. Use get_report_status to see which ones wait for approval.");
        const { status, step, reason } = found;
        const period = periodName(found);
        if (status === "published") {
          return { content: [{ type: "text", text: `The ${period} report is already published.` }], structuredContent: { runId, period, outcome: "already_published" as const } };
        }
        if (status === "running" || status === "waiting_for_confirmation") return toolError(`The ${period} report is not finished yet (${step}). Check get_report_status, and approve it once it waits for approval.`);
        if (status !== "waiting_for_approval") return toolError(`The ${period} report has ended and can't be approved. ${reason} Start a new one if it is still needed.`);
        const { orders = 0, revenue = 0 } = found.report?.total ?? {};
        const asked = await askFirst(ctx, request, {
          tool: "approve_report", args: { runId }, type: "PUBLISH",
          summary: `Publish the ${period} sales report to everyone in your company? This can't be undone.\nIt covers ${orders} order(s), ${found.currency} ${revenue}.`,
        }, token);
        if (asked) return asked;
        const payload: Approval = { approver: tenantEnvelope(ctx) };
        await (await env.SALES_REPORTS.get(runId)).sendEvent({ type: APPROVAL_EVENT, payload });
        const text = `Approval of the ${period} report was sent. It is published in a few seconds, after one more check that you are still an admin. Use get_report_status to confirm.`;
        return { content: [{ type: "text", text }], structuredContent: { runId, period, outcome: "approval_sent" as const } };
      } catch (error) {
        console.error("approve_report failed:", errorCode(error));
        return toolError("The approval could not be sent just now. Try again in a few seconds: approving twice does no harm.");
      }
    },
  );
}

