import { describe, expect, it } from "vitest";
import { back, split } from "../scripts/traffic-rules";

const all = (id: string) => ({ versions: [{ version_id: id, percentage: 100 }] });

describe("sharing the requests between versions", () => {
  it("gives the newest version a part, and the one customers use now the rest", () => {
    expect(split("v2", [all("v1")], 10)).toEqual([{ version_id: "v2", percentage: 10 }, { version_id: "v1", percentage: 90 }]);
    const running = { versions: [{ version_id: "v2", percentage: 10 }, { version_id: "v1", percentage: 90 }] };
    expect(split("v2", [running, all("v1")], 50)).toEqual([{ version_id: "v2", percentage: 50 }, { version_id: "v1", percentage: 50 }]);
    expect(split("v2", [running], 100)).toEqual([{ version_id: "v2", percentage: 100 }]);
  });

  it("refuses a share that makes no sense", () => {
    for (const share of [0, 101, 2.5, NaN]) expect(() => split("v2", [all("v1")], share)).toThrow(/whole number/);
    expect(() => split("v1", [all("v1")], 10)).toThrow(/nothing to split/);
  });
});

describe("going back", () => {
  it("returns to the version before, after a full release and during a split", () => {
    expect(back("v2", [all("v2"), all("v1")])).toEqual([{ version_id: "v1", percentage: 100 }]);
    expect(back("v2", [{ versions: [{ version_id: "v2", percentage: 90 }, { version_id: "v1", percentage: 10 }] }])).toEqual([{ version_id: "v1", percentage: 100 }]);
  });

  it("says so when there is nothing to go back to", () => {
    expect(() => back("v1", [all("v1")])).toThrow(/no earlier version/);
    expect(() => back("v1", [])).toThrow(/no earlier version/);
  });
});
