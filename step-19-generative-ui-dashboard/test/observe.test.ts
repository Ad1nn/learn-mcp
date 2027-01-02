import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import { errorCode, log, logProblem, observeJob, observeTool, withRequest, currentRequestId, type ToolResult } from "../src/observe";
import { tenantEnvelope } from "../src/tenant";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, seedCompany, SMALL } from "./db";
import { callOnce, callTool } from "./mcp";

// What the server tells its operators (src/observe.ts): enough to find a problem, and nothing private.

type Line = Record<string, unknown>;
const lines: Line[] = [];
function listen(): void {
  lines.length = 0;
  for (const level of ["log", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((text: unknown) => { lines.push(JSON.parse(String(text)) as Line); });
  }
}
afterEach(() => { vi.restoreAllMocks(); });
const calls = () => lines.filter((line) => line.kind === "tool_call");

describe("one line per tool call, over MCP", () => {
  let ann: SignedIn;
  beforeAll(async () => {
    ann = await newSignedInUser("observed");
    await asOwner((db) => seedCompany(db, ann.orgId, SMALL));
  });

  it("says who, which tool, how long and how it ended", async () => {
    listen();
    await callOnce(ann.token, "list_orders", {});
    expect(calls()).toEqual([{
      kind: "tool_call", requestId: expect.any(String), tool: "list_orders", orgId: ann.orgId, userId: ann.userId,
      app: expect.any(String), result: "ok", durationMs: expect.any(Number),
    }]);
  });

  it("tells a question, a refusal and a success apart", async () => {
    listen();
    await callTool(ann.token, "create_order", { customer: "Ann", items: [{ product: "Milk", quantity: 1 }] });
    await callOnce(ann.token, "create_order", { customer: "Nobody Known", items: [{ product: "Milk", quantity: 1 }] });
    expect(calls().map((line) => line.result)).toEqual(["asked", "ok", "refused"]);
    expect(new Set(calls().map((line) => line.requestId)).size).toBe(3);
  });

  it("holds nothing of what was in the call or the answer", async () => {
    listen();
    await callOnce(ann.token, "list_orders", { customer: "Ann" });
    await callOnce(ann.token, "create_order", { customer: "Private Person", items: [{ product: "Milk", quantity: 7 }] });
    await callOnce(ann.token, "list_company_members", {});
    expect(calls()).toHaveLength(3);
    expect(JSON.stringify(lines)).not.toMatch(/Private Person|Milk|Lahore|eyJ|@/);
  });
});

describe("a tool that answers politely while the database is down", () => {
  const fields = { tool: "list_orders", orgId: "acme", userId: "ann", app: "test" };
  const refused = (): ToolResult => "refused";

  it("is logged as failed, with the error's code and never its text", async () => {
    listen();
    const done = vi.fn();
    await observeTool(fields, async () => {
      logProblem("list_orders failed", Object.assign(new Error('Key (name)=(Private Person) already exists'), { code: "23505" }));
      return "Try again in a few seconds.";
    }, refused, done);
    expect(calls()).toMatchObject([{ result: "failed", errorType: "23505" }]);
    expect(done).toHaveBeenCalledWith("failed", expect.any(Number));
    expect(JSON.stringify(lines)).not.toContain("Private");
    expect(lines[0]!.requestId).toBe(calls()[0]!.requestId);
  });

  it("a refusal the user can fix stays a refusal", async () => {
    listen();
    await observeTool(fields, async () => "No such customer.", refused, () => {});
    expect(calls()).toMatchObject([{ result: "refused" }]);
    expect(calls()[0]).not.toHaveProperty("errorType");
  });

  it("an error that escapes is logged and passed on", async () => {
    listen();
    await expect(observeTool(fields, async () => { throw new RangeError("secret text"); }, refused, () => {})).rejects.toThrow(RangeError);
    expect(calls()).toMatchObject([{ result: "failed", errorType: "RangeError" }]);
    expect(JSON.stringify(lines)).not.toContain("secret text");
  });
});

describe("one ID from the request to its background work", () => {
  it("the envelope of a queue message or a Workflow carries the ID of the request", () => {
    withRequest("request-1", () => expect(tenantEnvelope({ orgId: "acme", userId: "ann" }).requestId).toBe("request-1"));
    expect(tenantEnvelope({ orgId: "acme", userId: "ann" }).requestId).not.toBe("request-1");
  });

  it("two pieces of work at the same time keep their own", async () => {
    const seen = await Promise.all(["one", "two"].map((id) => withRequest(id, async () => {
      await scheduler.wait(id === "one" ? 20 : 5);
      return currentRequestId();
    })));
    expect(seen).toEqual(["one", "two"]);
  });

  it("a job logs under that ID how it ended, also when it fails", async () => {
    listen();
    await observeJob("queue_message", "import.save_rows", { requestId: "request-1", attempt: 2 }, async () => "retry", (outcome) => outcome);
    await expect(observeJob("workflow_step", "save report", { requestId: "request-2" }, async () => { throw new Error("no"); })).rejects.toThrow();
    expect(lines).toMatchObject([
      { kind: "queue_message", name: "import.save_rows", requestId: "request-1", attempt: 2, outcome: "retry", durationMs: expect.any(Number) },
      { kind: "workflow_step", name: "save report", requestId: "request-2", outcome: "failed" },
    ]);
  });

  it("the spans change nothing about what a transaction gives back", async () => {
    const tenant = { orgId: "acme", database: "HYPERDRIVE" } as const;
    expect((await forTenant(tenant, (db) => db.query("SELECT 1 AS one"))).rows).toEqual([{ one: 1 }]);
    await expect(forTenant(tenant, (db) => db.query("SELECT nonsense"))).rejects.toMatchObject({ code: "42703" });
  });
});

describe("the type of an error", () => {
  it("is its code, or its class, and never its message", () => {
    expect(errorCode(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBe("ECONNREFUSED");
    expect(errorCode(new TypeError("private"))).toBe("TypeError");
    expect(errorCode("private")).toBe("unknown");
  });

  it("a line outside any request still works", () => {
    listen();
    log("anything", { n: 1 });
    expect(lines).toEqual([{ kind: "anything", n: 1 }]);
  });
});
