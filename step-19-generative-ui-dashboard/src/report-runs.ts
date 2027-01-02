import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import { logProblem, traced } from "./observe";
import { endReport, startReport, type Period } from "./reports";
import { getSettings } from "./settings";
import { tenantEnvelope, type TenantContext } from "./tenant";
import { oneLine, UNTRUSTED } from "./untrusted";
import { periodName, type ReportStatus } from "./widget-data";

// What the plain tools (report-tools.ts) and the MCP tasks (report-tasks.ts) share: starting a
// Workflow run, asking Cloudflare about it, and telling the model about it.

export const NEVER_STARTED = "The run never started, or stopped without saying why. Nothing was published. Start a new report.";

// What Cloudflare knows about a run. "missing": the row was saved, but the run never began.
// "unknown": we couldn't ask, so nobody should conclude anything.
export async function instanceState(runId: string): Promise<"alive" | "dead" | "missing" | "unknown"> {
  try {
    const { status } = await traced("workflow.status", { runId }, async () => (await env.SALES_REPORTS.get(runId)).status());
    return status === "errored" || status === "terminated" ? "dead" : status === "unknown" ? "unknown" : "alive";
  } catch (error) {
    if (error instanceof Error && /not[_ ]found/i.test(error.message)) return "missing";
    logProblem("The run's state could not be read", error);
    return "unknown";
  }
}

async function createInstance(ctx: TenantContext, runId: string): Promise<void> {
  try {
    await traced("workflow.create", { runId }, () => env.SALES_REPORTS.create({ id: runId, params: { tenant: tenantEnvelope(ctx) } }));
  } catch (error) {
    // Two calls at the same moment: the other one was first, and one run is all we want.
    if (!(error instanceof Error && error.message.includes("already_exists"))) throw error;
  }
}

// Starts a run, or finds the person's own one for the same months that is still going on.
export async function startRun(ctx: TenantContext, period: Period): Promise<{ runId: string; isNew: boolean }> {
  const { currency } = await getSettings(ctx);
  const start = () => forTenant(ctx, (db) => startReport(db, ctx, period, currency, crypto.randomUUID()), "write");
  let { runId, isNew } = await start();
  if (!isNew) {
    const state = await instanceState(runId);
    if (state === "dead") {
      // It stopped without being able to say so in the database. Close it and start afresh.
      const dead = runId;
      await forTenant(ctx, (db) => endReport(db, ctx, dead, "failed", NEVER_STARTED), "write");
      ({ runId, isNew } = await start());
    } else if (state === "missing") isNew = true;
  }
  // The row is saved before the run begins, so the run and the status always find it.
  if (isNew) await createInstance(ctx, runId);
  return { runId, isNew };
}

// Pakistan is 5 hours ahead of UTC, so its new month starts earlier.
export const thisMonth = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 7);

// The row says a run is going on. Does Cloudflare agree?
export async function withRealState(found: ReportStatus): Promise<ReportStatus> {
  if (found.status !== "running" && found.status !== "waiting_for_confirmation" && found.status !== "waiting_for_approval") return found;
  const state = await instanceState(found.runId);
  return state === "dead" || state === "missing" ? { ...found, status: "failed", reason: NEVER_STARTED } : found;
}

export function describe(found: ReportStatus): string {
  const { runId, status, step, progress, reason, currency, report } = found;
  const period = periodName(found);
  const head = `The ${period} sales report (run ${runId}) is ${status.replaceAll("_", " ")}.`;
  if (reason) return `${head} Last step: ${step}. ${reason}`;
  if (status === "waiting_for_confirmation") return `${head} It covers more than a year, so the person who started it must say whether to build it. The question belongs to its task.`;
  if (!report) return `${head} Current step: ${step}${progress.total ? ` (${progress.done} of ${progress.total} steps done)` : ""}.`;
  const { total, months, topProducts, topCustomers } = report;
  if (total.orders === 0) return `${head} There were no sales in ${period}.`;
  const best = months.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  const list = (rows: { name: string; revenue: number }[]) => rows.slice(0, 5).map((r) => `${oneLine(r.name)} (${r.revenue})`).join("; ");
  return `${head} ${status === "published" ? "Everyone in the company can see it." : "A company admin can approve it with approve_report."}\n${UNTRUSTED}\n` +
    `Money in ${currency}. Revenue ${total.revenue} from ${total.orders} order(s), ${total.units} unit(s). Best month: ${best.month} (${best.revenue}).\n` +
    `Top products: ${list(topProducts)}.\nTop customers: ${list(topCustomers)}.`;
}
