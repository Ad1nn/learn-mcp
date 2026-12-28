import { env, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Client } from "pg";
import { z } from "zod";
import { findRole } from "./auth";
import { errorCode, forTenant } from "./db";
import { endReport, openReport, publishReport, readPage, saveReport, UnknownReport, type Page } from "./reports";
import { tenantEnvelopeSchema, tenantFromEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

// The Workflow that builds one yearly sales report. Cloudflare saves what each step.do returns.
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
      const report = await step.do("open report", RETRY, () => inTenant(tenant, (db, who) => openReport(db, who, runId)));

      const pages: Page[] = [];
      let after: number | null = 0;
      for (let n = 1; after !== null; n++) {
        const from: number = after;
        const page: Page = await step.do(`read orders, page ${n}`, RETRY, () => inTenant(tenant, (db, who) => readPage(db, who, runId, report, from, n)));
        pages.push(page);
        after = page.nextAfter;
      }

      await step.do("save report", RETRY, () => inTenant(tenant, (db, who) => saveReport(db, who, runId, pages)));
    } catch (error) {
      await this.recordFailure(step, tenant, runId);
      throw error; // So the run also shows as failed in the Cloudflare dashboard.
    }

    // The run now sleeps in Cloudflare's storage and uses no CPU, until approve_report sends the event.
    const approval = await step
      .waitForEvent<Approval>("wait for approval", { type: APPROVAL_EVENT, timeout: "7 days" })
      .catch(() => null);
    if (!approval) {
      await step.do("expire report", RETRY, () => inTenant(tenant, (db, who) =>
        endReport(db, who, runId, "expired", "Nobody approved the report within 7 days, so it was not published. Start a new one if it is still needed.")));
      return "expired";
    }

    try {
      return await step.do("publish report", RETRY, () => {
        const { approver } = approvalSchema.parse(approval.payload);
        // approve_report finds runs only in the approver's own company, so this never happens.
        if (approver.orgId !== tenant.orgId) throw new NonRetryableError("The approval came from another company");
        return inTenant(tenant, (db, who) => publishReport(db, who, runId, approver.userId, () => whyMayNotPublish(who, approver.userId)));
      });
    } catch (error) {
      await this.recordFailure(step, tenant, runId);
      throw error;
    }
  }

  private recordFailure(step: WorkflowStep, tenant: TenantEnvelope, runId: string): Promise<void> {
    return step.do("record failure", RETRY, () => inTenant(tenant, (db, who) =>
      endReport(db, who, runId, "failed",
        "This step failed on every try, most likely because the database could not be reached. Nothing was published. Start a new report in a few minutes.")));
  }
}

// Runs one step's queries in the company's own database. The company is looked up again in every
// step, and each step has its own connection: neither would survive a pause between steps.
async function inTenant<T>(tenant: TenantEnvelope, work: (db: Client, who: Who) => Promise<T>): Promise<T> {
  try {
    const who = await tenantFromEnvelope(tenant);
    return await forTenant(who, (db) => work(db, who), "write");
  } catch (error) {
    if (error instanceof UnknownReport) throw new NonRetryableError("The report doesn't exist, or has ended");
    // Cloudflare keeps the text of a step's error, and a Postgres message can quote a row.
    console.error("A report step failed:", errorCode(error), "Request:", tenant.requestId);
    throw new Error(`The step could not be finished (${errorCode(error)})`);
  }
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
