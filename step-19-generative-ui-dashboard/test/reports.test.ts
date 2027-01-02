import { introspectWorkflow, introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { addUp, openReport, publishReport, readPage, readReport, saveReport, startReport, type Page } from "../src/reports";
import { tenantEnvelope } from "../src/tenant";
import { connectAgain, newSignedInUser, type SignedIn } from "./auth";
import { asOwner, RIVAL, seedCompany, SMALL } from "./db";
import { callTool, type ToolResult } from "./mcp";

// Real runs of the Workflow, with real SQL. introspectWorkflow lets a test make a step fail, skip
// the waiting between tries, and clean the runs up afterwards.

let ann: SignedIn; // Admin of a company with SMALL's sales.
let rival: SignedIn;
beforeAll(async () => {
  [ann, rival] = await Promise.all([newCompany("ann"), newCompany("rival", RIVAL)]);
}, 240_000);

async function newCompany(label: string, sales = SMALL): Promise<SignedIn> {
  const who = await newSignedInUser(label);
  await asOwner((db) => seedCompany(db, who.orgId, sales));
  return who;
}

// Someone who joins an existing company, connected to it.
async function newColleague(boss: SignedIn, role: "admin" | "member"): Promise<SignedIn> {
  const person = await newSignedInUser(role);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), boss.orgId, person.userId, role, new Date().toISOString()).run();
  return { ...person, orgId: boss.orgId, token: await connectAgain(person, boss.orgId) };
}

const ok = (result: ToolResult) => {
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent!;
};
const problem = (result: ToolResult) => {
  expect(result.isError, JSON.stringify(result.structuredContent)).toBe(true);
  return result.content[0]!.text;
};
const YEAR = { from: "2026-01", to: "2026-12" };
// callTool says nothing about tasks, so these are the answers for an app without them. See tasks.test.ts for the others.
const start = async (who: SignedIn) => ok(await callTool(who.token, "generate_sales_report", YEAR)) as { runId: string; outcome: string };
const status = (who: SignedIn, runId?: string) => callTool(who.token, "get_report_status", runId ? { runId } : {});
const approve = (who: SignedIn, runId: string) => callTool(who.token, "approve_report", { runId });
const until = (who: SignedIn, runId: string, wanted: string) =>
  expect.poll(async () => ok(await status(who, runId)).status, { timeout: 120_000, interval: 1_500 }).toBe(wanted);
const setRole = (who: SignedIn, role: string) =>
  env.AUTH_DB.prepare("UPDATE member SET role = ?1 WHERE userId = ?2 AND organizationId = ?3").bind(role, who.userId, who.orgId).run();
const removePerson = (who: SignedIn) => env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(who.userId, who.orgId).run();

// See SMALL in db.ts: every number can be worked out by hand.
const SMALL_REPORT = {
  total: { orders: 3, units: 18, revenue: 310 },
  months: [{ month: "2026-01", orders: 1, units: 12, revenue: 200 }, { month: "2026-02", orders: 2, units: 6, revenue: 110 }],
  topProducts: [{ name: "Apple", orders: 2, units: 15, revenue: 160 }, { name: "Milk", orders: 2, units: 3, revenue: 150 }],
  productsSold: 2,
  topCustomers: [{ name: "Ann", orders: 2, units: 17, revenue: 260 }, { name: "Ben", orders: 1, units: 1, revenue: 50 }],
  customersWithOrders: 2,
};

describe("from start to published, through the tools", () => {
  it("builds the report, waits, and publishes it after an admin's approval", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const member = await newColleague(ann, "member");
    const other = await newColleague(ann, "member");
    const { runId, outcome } = await start(member);
    expect(outcome).toBe("started");
    expect(await start(member)).toMatchObject({ runId, outcome: "already_started" });

    await until(member, runId, "waiting_for_approval");
    expect(ok(await status(member))).toMatchObject({ runId, step: "Waiting for approval", startedByYou: true, report: SMALL_REPORT, waitingForApproval: [] });
    // Private until it is published, except to those who may approve it.
    expect(problem(await status(other, runId))).toMatch(/no report with that run ID/);
    expect(ok(await status(ann))).toMatchObject({ runId, startedByYou: false, waitingForApproval: [{ runId, ...YEAR, startedByYou: false }] });
    expect(problem(await approve(member, runId))).toContain("Forbidden (403)");

    expect(ok(await approve(ann, runId))).toMatchObject({ outcome: "approval_sent" });
    await until(ann, runId, "published");
    expect(ok(await status(other, runId))).toMatchObject({ status: "published", step: "Published", report: SMALL_REPORT, waitingForApproval: [] });
    expect(ok(await approve(ann, runId))).toMatchObject({ outcome: "already_published" });
  });
});

describe("authority at run time", () => {
  it.each([
    ["the approver is demoted", (approver: SignedIn, _starter: SignedIn) => setRole(approver, "member"), /approved this report is no longer an admin/],
    ["the approver is removed", (approver: SignedIn, _starter: SignedIn) => removePerson(approver), /approved this report is no longer an admin/],
    ["the starter is removed", (_approver: SignedIn, starter: SignedIn) => removePerson(starter), /started this report is no longer in the company/],
  ])("%s between approval and publish: nothing is published", async (_name, loseTheRight, reason) => {
    const boss = await newCompany("boss");
    const [approver, starter] = [await newColleague(boss, "admin"), await newColleague(boss, "member")];
    await using runs = await introspectWorkflow(env.SALES_REPORTS);
    // The first try to publish fails, and the next comes 10 seconds later. The right is lost in between.
    await runs.modifyAll((m) => m.mockStepError({ name: "publish report" }, new Error("Neon is away"), 1));
    const { runId } = await start(starter);
    await until(boss, runId, "waiting_for_approval");
    ok(await approve(approver, runId));
    await loseTheRight(approver, starter);

    await until(boss, runId, "refused");
    expect(ok(await status(boss, runId))).toMatchObject({ status: "refused", publishedAt: null, reason: expect.stringMatching(reason) });
    // Having the right again doesn't bring it back.
    await setRole(approver, "admin");
    expect(problem(await approve(boss, runId))).toMatch(/has ended and can't be approved/);
  });
});

describe("when steps fail", () => {
  it("a step that fails twice is tried again, and the report is right", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORTS);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      for (const name of ["open report", "read orders, page 1", "save report"]) await m.mockStepError({ name }, new Error("Neon is away"), 2);
    });
    const who = await newCompany("bumpy");
    const { runId } = await start(who);
    await until(who, runId, "waiting_for_approval");
    expect(ok(await status(who, runId)).report).toEqual(SMALL_REPORT);
  });

  it("a step that fails on every try ends the run, says where and what to do, and a new run can start", async () => {
    const who = await newCompany("unlucky");
    let failedRun: string;
    {
      await using runs = await introspectWorkflow(env.SALES_REPORTS);
      await runs.modifyAll(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "read orders, page 1" }, new Error("Neon is away"));
      });
      failedRun = (await start(who)).runId;
      await until(who, failedRun, "failed");
      const failed = await status(who, failedRun);
      expect(ok(failed)).toMatchObject({ step: "Reading orders, page 1", report: null, reason: expect.stringMatching(/failed on every try.*Start a new report/) });
      expect(JSON.stringify(failed)).not.toContain("Neon is away");
      expect(problem(await approve(who, failedRun))).toMatch(/has ended/);
    }
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const { runId, outcome } = await start(who);
    expect(outcome).toBe("started");
    expect(runId).not.toBe(failedRun);
    await until(who, runId, "waiting_for_approval");
  });

  it("a report nobody approves expires", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORTS);
    await runs.modifyAll((m) => m.forceEventTimeout({ name: "wait for approval" }));
    const who = await newCompany("quiet");
    const { runId } = await start(who);
    await until(who, runId, "expired");
    expect(ok(await status(who, runId))).toMatchObject({ publishedAt: null, reason: expect.stringMatching(/within 7 days/) });
  });

  it("a report whose run never began is picked up by the next start", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const who = await newCompany("halfway");
    const runId = crypto.randomUUID();
    await forTenant(who, (db) => startReport(db, who, YEAR, "PKR", runId), "write"); // Saved, but nothing was started.
    expect(ok(await status(who, runId))).toMatchObject({ status: "failed", reason: expect.stringMatching(/never started/) });
    expect(await start(who)).toMatchObject({ runId, outcome: "started" });
    await until(who, runId, "waiting_for_approval");
  });
});

describe("every step is safe to run twice", () => {
  it("gives the same report, publishes once, and pages add up to the whole", async () => {
    const who = await newCompany("twice");
    const runId = crypto.randomUUID();
    const inDb = <T>(work: Parameters<typeof forTenant<T>>[1]) => forTenant(who, work, "write");
    await inDb((db) => startReport(db, who, YEAR, "PKR", runId));
    const open = await inDb((db) => openReport(db, who, runId));
    // An order added now is not part of this report, also when the first step runs again.
    await asOwner((db) => db.query(
      `WITH o AS (INSERT INTO orders (org_id, order_number, order_date, customer_id) SELECT $1, 'LATE', '2026-03-01', min(customer_id) FROM customers WHERE org_id = $1 RETURNING order_id)
       INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, o.order_id, (SELECT min(product_id) FROM products WHERE org_id = $1), 1, 999 FROM o`, [who.orgId]));
    expect(await inDb((db) => openReport(db, who, runId))).toEqual(open);

    const pages: Page[] = [];
    for (let after: number | null = 0, n = 1; after !== null; n++) {
      const from: number = after;
      const read = () => inDb((db) => readPage(db, who, runId, open, from, n, 1));
      const page: Page = await read();
      expect(await read()).toEqual(page);
      pages.push(page);
      after = page.nextAfter;
    }
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(addUp(pages, "all")[0]).toMatchObject({ orders: 3, units: 18, cents: 31_000 });

    const now = () => inDb((db) => readReport(db, { ...who, role: "admin" }, runId));
    await inDb((db) => saveReport(db, who, runId, pages));
    const saved = await now();
    expect(saved!.report).toEqual(SMALL_REPORT);
    await inDb((db) => saveReport(db, who, runId, pages));
    expect(await now()).toEqual(saved);

    expect(await inDb((db) => publishReport(db, who, runId, who.userId, async () => null))).toBe("published");
    const published = await now();
    // The second time nobody is even asked again: it is done.
    expect(await inDb((db) => publishReport(db, who, runId, who.userId, async () => "Refused: too late"))).toBe("published");
    await inDb((db) => saveReport(db, who, runId, []));
    expect(await now()).toEqual(published);
  });
});

describe("another company's run", () => {
  it("can't be seen or approved, and looks the same as one that doesn't exist", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const { runId } = await start(rival);
    await until(rival, runId, "waiting_for_approval");
    const nowhere = crypto.randomUUID();
    expect(problem(await status(ann, runId))).toBe(problem(await status(ann, nowhere)));
    expect(problem(await approve(ann, runId))).toBe(problem(await approve(ann, nowhere)));
    expect(ok(await status(rival, runId))).toMatchObject({ status: "waiting_for_approval" });
  });

  it("can't be written by a run whose envelope names someone else, or nobody", async () => {
    const runId = crypto.randomUUID();
    await forTenant(rival, (db) => startReport(db, rival, { from: "2025-01", to: "2025-12" }, "PKR", runId), "write");
    for (const params of [{ tenant: tenantEnvelope(ann) }, { tenant: { ...tenantEnvelope(ann), orgId: rival.orgId } }, {}]) {
      await using run = await introspectWorkflowInstance(env.SALES_REPORTS, runId);
      await env.SALES_REPORTS.create({ id: runId, params: params as { tenant: ReturnType<typeof tenantEnvelope> } });
      await run.waitForStatus("errored");
    }
    expect(await forTenant(rival, (db) => readReport(db, { ...rival, role: "admin" }, runId))).toMatchObject({ status: "running", step: "Starting" });
  });
});
