import { describe, expect, it } from "vitest";
import toolChoice from "../evals/tool-choice.json";
import oracle from "../verification/oracle.json";
import { holds, problemWith, type EvalCase } from "../scripts/eval-check";
import { matches, pick } from "../scripts/oracle-check";
import { TOOL_SCOPES } from "../src/scopes";
import { newSignedInUser } from "./auth";
import { rpc } from "./mcp";

// The checks that judge the evals and the oracle. A judge that always says "pass" is worse than none.

const base: EvalCase = { id: 1, who: "staff", prompt: "", tool: "create_order", args: { customer: "Lahore Traders", items: [{ product: "Milk", quantity: 2 }] }, widget: null };
const good = { customer: "lahore traders ", items: [{ product: "Milk", quantity: 2 }], orderDate: "2026-12-31" };

describe("judging a tool choice", () => {
  it("passes the right tool with the right arguments, whatever else is given", () => {
    expect(problemWith(base, [{ tool: "create_order", args: good }])).toBeNull();
  });

  it("fails another tool, no tool, a wrong argument and a product too many", () => {
    expect(problemWith(base, [{ tool: "add_to_draft", args: good }])).toMatch(/add_to_draft/);
    expect(problemWith(base, [])).toMatch(/no tool/);
    expect(problemWith(base, [{ tool: "create_order", args: { ...good, customer: "Multan Mills" } }])).toMatch(/customer/);
    expect(problemWith(base, [{ tool: "create_order", args: { ...good, items: [...good.items, { product: "Honey", quantity: 1 }] } }])).toMatch(/items/);
  });

  it("only the first call counts, and a prompt that needs no tool must get none", () => {
    expect(problemWith(base, [{ tool: "list_orders", args: {} }, { tool: "create_order", args: good }])).not.toBeNull();
    expect(problemWith({ ...base, tool: null, args: {} }, [])).toBeNull();
    expect(problemWith({ ...base, tool: null, args: {} }, [{ tool: "list_orders", args: {} }])).not.toBeNull();
  });

  it("wants the named parts on a dashboard, and allows more", () => {
    const wanted: EvalCase = { ...base, tool: "show_dashboard", args: { from: "2026-10-01" }, parts: [{ type: "key_numbers", show: ["revenue"] }] };
    const call = (parts: unknown[], from = "2026-10-01") => [{ tool: "show_dashboard", args: { parts, from } }];
    expect(problemWith(wanted, call([{ type: "chart", by: "month" }, { type: "key_numbers", show: ["orders", "revenue"] }]))).toBeNull();
    expect(problemWith(wanted, call([{ type: "key_numbers", show: ["orders"] }]))).toMatch(/missing part/);
    expect(problemWith(wanted, call([{ type: "chart", by: "month" }]))).toMatch(/missing part/);
    expect(problemWith(wanted, call([{ type: "key_numbers", show: ["revenue"] }], "2026-09-01"))).toMatch(/from/);
  });

  it("* wants a value, but any will do", () => {
    expect(holds("anything", "*")).toBe(true);
    expect(holds(undefined, "*")).toBe(false);
  });
});

describe("comparing with the oracle", () => {
  it("finds one value or a whole column", () => {
    const answer = { total: { revenue: 5 }, rows: [{ label: "a" }, { label: "b" }] };
    expect(pick(answer, "total.revenue")).toBe(5);
    expect(pick(answer, "rows.*.label")).toEqual(["a", "b"]);
    expect(pick(answer, "nothing.here")).toBeUndefined();
  });

  it("catches a wrong total, a wrong order and a missing row", () => {
    expect(matches(100.004, 100)).toBe(true);
    expect(matches(100.01, 100)).toBe(false);
    expect(matches(undefined, 0)).toBe(false);
    expect(matches(["b", "a"], ["a", "b"])).toBe(false);
    expect(matches(["a"], ["a", "b"])).toBe(false);
    expect(matches([], [])).toBe(true);
  });
});

describe("the question sets", () => {
  it("there are 20 prompts, and each expected tool, argument and widget exists", async () => {
    const { token } = await newSignedInUser("evals");
    const { tools } = (await rpc(token, "tools/list")).result as {
      tools: { name: string; inputSchema: { properties?: Record<string, unknown> }; _meta?: { ui?: { resourceUri?: string } } }[];
    };
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(TOOL_SCOPES).sort());
    expect(toolChoice.cases).toHaveLength(20);
    for (const { id, tool, args, widget } of toolChoice.cases as EvalCase[]) {
      if (tool === null) continue;
      const found = tools.find((t) => t.name === tool);
      expect(found, `prompt ${id}: ${tool}`).toBeDefined();
      for (const key of Object.keys(args)) expect(found!.inputSchema.properties, `prompt ${id}`).toHaveProperty(key);
      const uri = found!._meta?.ui?.resourceUri;
      expect(uri ?? null, `prompt ${id}`).toBe(widget && `ui://stockroom/${widget}.html`);
    }
    for (const { id, tool } of oracle.cases) expect(tools.some((t) => t.name === tool), `oracle case ${id}`).toBe(true);
  });
});
