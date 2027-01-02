import { env, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Client } from "pg";
import { z } from "zod";
import { BACKGROUND, saveAudit } from "./audit";
import { findRole } from "./auth";
import { forTenant } from "./db";
import { errorCode, logProblem, observeJob } from "./observe";
import { askToConfirm, endReport, goOn, monthsIn, openReport, publishReport, readPage, saveReport, UnknownReport, type Page } from "./reports";
import { tenantEnvelopeSchema, tenantFromEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

// The Workflow that builds one sales report. Cloudflare saves what each step.do returns.
// After a crash, a redeploy or a long wait, run() starts again from the top, but finished steps
// give their saved answer at once instead of running again.
//
// So the rules here: everything that reads or writes is inside a step, a step's name is always the
// same for the same work, and nothing is kept in a variable that didn't come from a step.

export const reportParamsSchema = z.strictObject({ tenant: tenantEnvelopeSchema });
export type ReportParams = z.infer<typeof reportParamsSchema>;

export const APPROVAL_EVENT = "report-approval";
// Who approved, from the verified token of the person who called approve_report.
export const approvalSchema = z.strictObject({ approver: tenantEnvelopeSchema });
export type Approval = z.infer<typeof approvalSchema>;

// A report over more months than this asks the person first.
export const MONTHS_WITHOUT_ASKING = 12;
export const CONFIRMATION_EVENT = "report-confirmation";
// The answer to that question, and who gave it: from the verified token of the tasks/update call.
export const confirmationSchema = z.strictObject({ answeredBy: tenantEnvelopeSchema, goOn: z.boolean() });
export type Confirmation = z.infer<typeof confirmationSchema>;

// Five more tries after the first, 10, 20, 40, 80 and 160 seconds apart: about five minutes, enough for a
// database that is asleep or a short outage.
const RETRY: WorkflowStepConfig = { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

type Who = Pick<TenantContext, "orgId" | "userId" | "database">;

export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  override async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<string> {
    const params = reportParamsSchema.safeParse(event.payload);
    // Only our own tool starts runs, so this is a bug. No retry can repair it.
    if (!params.success) throw new NonRetryableError("The run has no valid tenant envelope");
    const { tenant } = params.data;
    const runId = event.instanceId;

    try {
      const report = await step.do("open report", RETRY, () => inTenant("open report", tenant, (db, who) => openReport(db, who, runId)));

      if (monthsIn(report) > MONTHS_WITHOUT_ASKING && !(await this.confirmed(step, tenant, runId))) return "cancelled";

      const pages: Page[] = [];
      let after: number | null = 0;
      for (let n = 1; after !== null; n++) {
        const from: number = after;
        const page: Page = await step.do(`read orders, page ${n}`, RETRY, () => inTenant(`read orders, page ${n}`, tenant, (db, who) => readPage(db, who, runId, report, from, n)));
        pages.push(page);
        after = page.nextAfter;
      }

      const saved = await step.do("save report", RETRY, () => inTenant("save report", tenant, async (db, who) => {
        // Reading many pages takes time. Someone removed meanwhile gets no report.
        if (!(await findRole(env, who.userId, who.orgId))) {
          await endReport(db, who, runId, "cancelled", "Cancelled: the person who started this report is no longer in the company");
          return false;
        }
        await saveReport(db, who, runId, pages);
        return true;
      }));
      if (!saved) return "cancelled";
    } catch (error) {
      await this.recordFailure(step, tenant, runId);
      throw error; // So the run also shows as failed in the Cloudflare dashboard.
    }

    // The run now sleeps in Cloudflare's storage and uses no CPU, until approve_report sends the event.
    const approval = await step
      .waitForEvent<Approval>("wait for approval", { type: APPROVAL_EVENT, timeout: "7 days" })
      .catch(() => null);
    if (!approval) {
      await step.do("expire report", RETRY, () => inTenant("expire report", tenant, (db, who) =>
        endReport(db, who, runId, "expired", "Nobody approved the report within 7 days, so it was not published. Start a new one if it is still needed.")));
      return "expired";
    }

    try {
      return await step.do("publish report", RETRY, () => {
        const { approver } = approvalSchema.parse(approval.payload);
        // approve_report finds runs only in the approver's own company, so this never happens.
        if (approver.orgId !== tenant.orgId) throw new NonRetryableError("The approval came from another company");
        return inTenant("publish report", tenant, async (db, who) => {
          const outcome = await publishReport(db, who, runId, approver.userId, () => whyMayNotPublish(who, approver.userId));
          await saveAudit(who, { actor: approver.userId, app: BACKGROUND, action: "report.publish", result: outcome === "published" ? "ok" : "refused" });
          return outcome;
        });
      });
    } catch (error) {
      await this.recordFailure(step, tenant, runId);
      throw error;
    }
  }

  // Asks the person who started a big report, and sleeps until they answer. True: go on.
  private async confirmed(step: WorkflowStep, tenant: TenantEnvelope, runId: string): Promise<boolean> {
    await step.do("ask to confirm", RETRY, () => inTenant("ask to confirm", tenant, (db, who) => askToConfirm(db, who, runId)));
    const answer = await step
      .waitForEvent<Confirmation>("wait for the answer", { type: CONFIRMATION_EVENT, timeout: "1 day" })
      .catch(() => null);
    return step.do("check the answer", RETRY, () => inTenant("check the answer", tenant, async (db, who) => {
      const reason = await whyNotGoOn(who, answer && confirmationSchema.parse(answer.payload));
      if (!reason) return goOn(db, who, runId);
      await endReport(db, who, runId, "cancelled", reason);
      return false;
    }));
  }

  private recordFailure(step: WorkflowStep, tenant: TenantEnvelope, runId: string): Promise<void> {
    return step.do("record failure", RETRY, () => inTenant("record failure", tenant, (db, who) =>
      endReport(db, who, runId, "failed",
        "This step failed on every try, most likely because the database could not be reached. Nothing was published. Start a new report in a few minutes.")));
  }
}

// Runs one step's queries in the company's own database. The company is looked up again in every
// step, and each step has its own connection: neither would survive a pause between steps.
async function inTenant<T>(name: string, tenant: TenantEnvelope, work: (db: Client, who: Who) => Promise<T>): Promise<T> {
  const { orgId, userId, requestId } = tenant;
  return observeJob("workflow_step", name, { requestId, orgId, userId }, async () => {
    try {
      const who = await tenantFromEnvelope(tenant);
      return await forTenant(who, (db) => work(db, who), "write");
    } catch (error) {
      if (error instanceof UnknownReport) throw new NonRetryableError("The report doesn't exist, or has ended");
      // Cloudflare keeps the text of a step's error, and a Postgres message can quote a row.
      logProblem("A report step failed", error, { step: name });
      throw new Error(`The step could not be finished (${errorCode(error)})`);
    }
  });
}

// The answer may come a day after the start, so the membership is read from the sign-in database now.
async function whyNotGoOn(starter: Who, answer: Confirmation | null): Promise<string | null> {
  if (!answer) return "Cancelled: nobody answered within 24 hours whether to build this big report";
  const { answeredBy } = answer;
  // tasks/update finds only the caller's own tasks, so this never happens. If it does, it is not a yes.
  if (answeredBy.orgId !== starter.orgId || answeredBy.userId !== starter.userId) return "Cancelled: the answer did not come from the person who started this report";
  if (!(await findRole(env, starter.userId, starter.orgId))) return "Cancelled: the person who started this report is no longer in the company";
  return answer.goOn ? null : "Cancelled: the person who started this report chose not to build it";
}

// Both roles are read from the sign-in database now. Neither is in the envelope or the event.
async function whyMayNotPublish(starter: Who, approverId: string): Promise<string | null> {
  if ((await findRole(env, approverId, starter.orgId)) !== "admin") {
    return "Refused: the person who approved this report is no longer an admin of the company";
  }
  if (!(await findRole(env, starter.userId, starter.orgId))) {
    return "Refused: the person who started this report is no longer in the company";
  }
  return null;
}
