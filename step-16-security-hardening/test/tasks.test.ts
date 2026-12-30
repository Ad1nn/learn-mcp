import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { CONFIRMATION_EVENT, type Confirmation } from "../src/report-workflow";
import { tenantEnvelope } from "../src/tenant";
import { connectAgain, newSignedInUser, type SignedIn } from "./auth";
import { asOwner, RIVAL, seedCompany, SMALL } from "./db";
import { callTool, rawRpc, rpc, type RpcBody, type ToolResult } from "./mcp";

// Sales reports as MCP tasks, spoken to the way an app does it: real requests, real Workflow runs, real SQL.

const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };
const CLAUDE = { ...TASKS, elicitation: { form: {} } };
const YEAR = { from: "2026-01", to: "2026-12" };
const BIG = { from: "2025-07", to: "2026-12" }; // 18 months, with all of SMALL's orders in them.

type Task = {
  resultType: string; taskId: string; status: string; statusMessage: string; createdAt: string; lastUpdatedAt: string; ttlMs: null; pollIntervalMs: number;
  inputRequests?: Record<string, { method: string; params: { message: string; requestedSchema: object } }>; result?: ToolResult; error?: { code: number; message: string };
};

let ann: SignedIn;
let rival: SignedIn;
beforeAll(async () => {
  [ann, rival] = await Promise.all([newCompany("ann"), newCompany("rival", RIVAL)]);
}, 240_000);

async function newCompany(label: string, sales = SMALL): Promise<SignedIn> {
  const who = await newSignedInUser(label);
  await asOwner((db) => seedCompany(db, who.orgId, sales));
  return who;
}
async function newColleague(boss: SignedIn, role: "admin" | "member"): Promise<SignedIn> {
  const person = await newSignedInUser(role);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), boss.orgId, person.userId, role, new Date().toISOString()).run();
  return { ...person, orgId: boss.orgId, token: await connectAgain(person, boss.orgId) };
}

const NAME = "generate_sales_report";
const generate = async (who: SignedIn, period: object, app: Record<string, unknown> = CLAUDE) =>
  (await rpc(who.token, "tools/call", { name: NAME, arguments: period }, NAME, app)).result as Task & ToolResult;
const onTask = (who: SignedIn, method: "get" | "update" | "cancel", taskId: string, more: object = {}): Promise<RpcBody> =>
  rpc(who.token, `tasks/${method}`, { taskId, ...more }, taskId, CLAUDE);
const get = async (who: SignedIn, taskId: string) => {
  const { result, error } = await onTask(who, "get", taskId);
  expect(error).toBeUndefined();
  return result as Task;
};
const until = async (who: SignedIn, taskId: string, wanted: string): Promise<Task> => {
  await expect.poll(async () => (await get(who, taskId)).status, { timeout: 120_000, interval: 1_500 }).toBe(wanted);
  return get(who, taskId);
};
const answer = (who: SignedIn, taskId: string, response: unknown, key = "confirm-big-report") => onTask(who, "update", taskId, { inputResponses: { [key]: response } });
const YES = { action: "accept", content: { confirm: true } };
const DONE = { resultType: "complete" };
const runState = async (taskId: string) => (await (await env.SALES_REPORTS.get(taskId)).status()).status;

describe("what an app is told", () => {
  it("the server says it supports tasks", async () => {
    const { capabilities } = (await rpc(ann.token, "server/discover")).result as { capabilities: { extensions: Record<string, unknown> } };
    expect(capabilities.extensions).toHaveProperty(["io.modelcontextprotocol/tasks"]);
  });

  it("an app without tasks gets a normal answer, and the plain tools do the rest", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const who = await newCompany("plain");
    const { resultType, content, structuredContent } = await generate(who, YEAR, {});
    expect(resultType).toBe("complete");
    expect(content[0]!.text).toContain("get_report_status");
    const { runId } = structuredContent as { runId: string };
    await expect.poll(async () => (await callTool(who.token, "get_report_status", { runId })).structuredContent?.status, { timeout: 120_000, interval: 1_500 }).toBe("waiting_for_approval");
  });

  it.each([["no tasks", { elicitation: {} }], ["no forms", TASKS], ["only links", { ...TASKS, elicitation: { url: {} } }]])("a big report needs an app that can ask: %s", async (_name, app) => {
    const refused = await generate(ann, BIG, app);
    expect(refused).toMatchObject({ resultType: "complete", isError: true });
    expect(refused.content[0]!.text).toMatch(/Nothing was started/);
  });

  it.each([[{ from: "2026-05", to: "2026-04" }, /Swap/], [{ from: "2020-01", to: "2023-01" }, /at most 36/], [{ from: "2090-01", to: "2090-02" }, /future/], [{ from: "2026-13", to: "2026-13" }, /Invalid arguments/]])(
    "refuses %o", async (period, why) => {
      const refused = await generate(ann, period);
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toMatch(why);
    });
});

describe("from start to result", () => {
  it("gives a task at once, then the numbers, and a finished task never changes", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const who = await newCompany("task");
    const task = await generate(who, YEAR);
    expect(task).toMatchObject({ resultType: "task", ttlMs: null, pollIntervalMs: 3000, statusMessage: expect.any(String) });
    for (const time of [task.createdAt, task.lastUpdatedAt]) expect(new Date(time).toISOString()).toBe(time);
    // Asked again while it goes on: the same task.
    const again = await generate(who, YEAR);
    if (again.status === "working") expect(again.taskId).toBe(task.taskId);

    const done = await until(who, task.taskId, "completed");
    expect(done).toMatchObject({
      resultType: "complete", statusMessage: "Waiting for approval (3 of 3 steps done)",
      result: { structuredContent: { ...YEAR, progress: { done: 3, total: 3 }, report: { total: { orders: 3, units: 18, revenue: 310 } } } },
    });
    expect(done.result!.content[0]!.text).toMatch(/Revenue 310 from 3 order/);
    // Too late to cancel. The report still waits for its approval, and publishing it leaves the task as it is.
    expect((await onTask(who, "cancel", task.taskId)).result).toMatchObject(DONE);
    expect((await get(who, task.taskId)).status).toBe("completed");
    expect((await callTool(who.token, "approve_report", { runId: task.taskId })).isError).toBeFalsy();
    await expect.poll(async () => (await get(who, task.taskId)).result!.structuredContent!.status, { timeout: 60_000, interval: 1_500 }).toBe("published");
    expect((await get(who, task.taskId)).status).toBe("completed");
  });

  it("a step that fails on every try makes the task fail, with a plain reason", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORTS);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read orders, page 1" }, new Error("Neon is away"));
    });
    const who = await newCompany("unlucky");
    const failed = await until(who, (await generate(who, YEAR)).taskId, "failed");
    expect(failed.error).toMatchObject({ code: -32603, message: expect.stringMatching(/failed on every try/) });
    expect(JSON.stringify(failed)).not.toContain("Neon is away");
  });
});

describe("a report over more than a year", () => {
  it("asks with its size, ignores what it didn't ask, and goes on after a yes", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const who = await newCompany("big");
    const { taskId } = await generate(who, BIG);
    const { inputRequests } = await until(who, taskId, "input_required");
    expect(Object.keys(inputRequests!)).toEqual(["confirm-big-report"]);
    expect(inputRequests!["confirm-big-report"]).toMatchObject({
      method: "elicitation/create", params: { mode: "form", message: expect.stringMatching(/18 months \(2025-07 to 2026-12\) and 3 orders/), requestedSchema: { required: ["confirm"] } },
    });
    expect((await answer(who, taskId, YES, "another-question")).result).toMatchObject(DONE);
    expect((await answer(who, taskId, { action: "maybe" })).error?.code).toBe(-32602);
    expect((await get(who, taskId)).status).toBe("input_required");
    expect((await callTool(who.token, "approve_report", { runId: taskId })).content[0]!.text).toMatch(/not finished yet/);

    expect((await answer(who, taskId, YES)).result).toMatchObject(DONE);
    const done = await until(who, taskId, "completed");
    expect(done.inputRequests).toBeUndefined();
    expect(done.result!.structuredContent).toMatchObject({ ...BIG, report: { total: { orders: 3, units: 18, revenue: 310 } } });
    // An answer that comes too late changes nothing.
    expect((await answer(who, taskId, { action: "decline" })).result).toMatchObject(DONE);
    expect((await get(who, taskId)).status).toBe("completed");
  });

  it.each([["declines", { action: "decline" }], ["closes the form", { action: "cancel" }], ["leaves the box empty", { action: "accept", content: { confirm: false } }]])(
    "is cancelled when the person %s", async (_name, response) => {
      await using _runs = await introspectWorkflow(env.SALES_REPORTS);
      const who = await newCompany("no");
      const { taskId } = await generate(who, BIG);
      await until(who, taskId, "input_required");
      await answer(who, taskId, response);
      expect((await until(who, taskId, "cancelled")).statusMessage).toMatch(/chose not to build it/);
    });

  it("is cancelled when nobody answers in 24 hours", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORTS);
    await runs.modifyAll((m) => m.forceEventTimeout({ name: "wait for the answer" }));
    const who = await newCompany("away");
    expect((await until(who, (await generate(who, BIG)).taskId, "cancelled")).statusMessage).toMatch(/nobody answered within 24 hours/);
  });
});

describe("authority at run time", () => {
  it("the person is removed while the task waits: their answer is refused, and one already on its way cancels the task", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const boss = await newCompany("boss");
    const member = await newColleague(boss, "member");
    const { taskId } = await generate(member, BIG);
    await until(member, taskId, "input_required");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(member.userId, member.orgId).run();

    expect((await rawRpc(member.token, "tasks/update", { taskId, inputResponses: { "confirm-big-report": YES } }, taskId, CLAUDE)).status).toBe(403);
    // This yes passed that check a moment before the removal, and reaches the Workflow after it.
    const payload: Confirmation = { answeredBy: tenantEnvelope(member), goOn: true };
    await (await env.SALES_REPORTS.get(taskId)).sendEvent({ type: CONFIRMATION_EVENT, payload });
    await expect.poll(async () => (await callTool(boss.token, "get_report_status", { runId: taskId })).structuredContent, { timeout: 120_000, interval: 1_500 })
      .toMatchObject({ status: "cancelled", report: null, reason: expect.stringMatching(/no longer in the company/) });
  });

  it("a yes from someone else is not a yes", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const { taskId } = await generate(ann, BIG);
    await until(ann, taskId, "input_required");
    const payload: Confirmation = { answeredBy: tenantEnvelope(rival), goOn: true };
    await (await env.SALES_REPORTS.get(taskId)).sendEvent({ type: CONFIRMATION_EVENT, payload });
    expect((await until(ann, taskId, "cancelled")).statusMessage).toMatch(/did not come from the person/);
  });
});

describe("cancelling", () => {
  it("terminates the Workflow run, is safe to repeat, and a new report can start", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const who = await newCompany("stop");
    const { taskId } = await generate(who, BIG);
    await until(who, taskId, "input_required");
    expect(await runState(taskId)).not.toBe("terminated");
    expect((await onTask(who, "cancel", taskId)).result).toMatchObject(DONE);
    expect(await runState(taskId)).toBe("terminated");
    expect(await get(who, taskId)).toMatchObject({ status: "cancelled", statusMessage: "Cancelled by the person who started it" });
    expect((await onTask(who, "cancel", taskId)).result).toMatchObject(DONE);
    // A yes after that starts nothing.
    expect((await answer(who, taskId, YES)).result).toMatchObject(DONE);
    expect((await get(who, taskId)).status).toBe("cancelled");
    expect((await generate(who, BIG)).taskId).not.toBe(taskId);
  });
});

describe("someone else's task", () => {
  it("another company, a colleague and an admin get the same answer as for a task that doesn't exist", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORTS);
    const boss = await newCompany("chief");
    const member = await newColleague(boss, "member");
    const { taskId } = await generate(member, BIG);
    await until(member, taskId, "input_required");
    const nowhere = crypto.randomUUID();
    for (const who of [ann, boss]) {
      for (const method of ["get", "update", "cancel"] as const) {
        const more = method === "update" ? { inputResponses: { "confirm-big-report": YES } } : {};
        const refused = await onTask(who, method, taskId, more);
        expect(refused.error, method).toMatchObject({ code: -32602, message: "Task not found" });
        expect(refused.error).toEqual((await onTask(who, method, nowhere, more)).error);
        expect(refused.error).toEqual((await onTask(who, method, "not-an-id", more)).error);
      }
    }
    expect((await rawRpc(null, "tasks/get", { taskId }, taskId, CLAUDE)).status).toBe(401);
    // Nothing they tried reached it.
    expect((await get(member, taskId)).status).toBe("input_required");
    expect(await runState(taskId)).not.toBe("terminated");
  });
});
