import { describe, expect, it } from "vitest";
import type { Evidence } from "../scripts/evidence";
import { judge } from "../scripts/gate-rules";

const at = "2027-01-02";
const good: Evidence = {
  commit: "abc1234", serverCode: "same",
  isolation: { attempts: 40, leaks: 0, at }, oracle: { matched: 6, of: 6, at }, browser: { passed: 4, of: 4, at }, evals: { passed: 29, of: 30, at },
};
const state = (change: Partial<Evidence>) => judge({ ...good, ...change }, "same").state;

describe("the gate before production", () => {
  it("opens when every result is good and belongs to this code", () => expect(state({})).toBe("ready"));
  it("waits without results, with one missing, or with results of other code", () => {
    expect(judge(null, "same").state).toBe("waiting");
    expect(state({ evals: undefined })).toBe("waiting");
    expect(judge(good, "changed").state).toBe("waiting");
  });
  it("blocks a leak, a wrong answer, a broken widget and worse evals", () => {
    expect(state({ isolation: { attempts: 40, leaks: 1, at } })).toBe("blocked");
    expect(state({ oracle: { matched: 5, of: 6, at } })).toBe("blocked");
    expect(state({ browser: { passed: 3, of: 4, at } })).toBe("blocked");
    expect(state({ evals: { passed: 28, of: 30, at } })).toBe("blocked");
  });
  it("blocks a check that tried nothing, or only a part", () => {
    expect(state({ isolation: { attempts: 0, leaks: 0, at } })).toBe("blocked");
    expect(state({ oracle: { matched: 0, of: 0, at } })).toBe("blocked");
    expect(state({ evals: { passed: 5, of: 5, at } })).toBe("blocked");
  });
  it("blocks a bad result even while another is missing", () => expect(state({ evals: undefined, oracle: { matched: 5, of: 6, at } })).toBe("blocked"));
});
