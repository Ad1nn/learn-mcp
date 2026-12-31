import { describe, expect, it } from "vitest";
import { MAX_ROWS, readOrdersCsv } from "../src/csv";
import { asRanges, checkRow, messagesFor } from "../src/imports";

// No database here: reading the file, checking one row, and cutting rows into messages.

const HEADER = "order_date,customer,product,quantity,unit_price";
const line = "2026-01-05,Ann,Apple,2,10";

describe("reading the file", () => {
  it("numbers rows as a spreadsheet does, and skips blank lines without shifting the numbers", () => {
    expect(readOrdersCsv(`\uFEFF${HEADER}\r\n${line}\r\n\r\n,,,,\r\n${line}\r\n`)).toEqual([
      { row: 2, cells: ["2026-01-05", "Ann", "Apple", "2", "10"] },
      { row: 5, cells: ["2026-01-05", "Ann", "Apple", "2", "10"] },
    ]);
  });

  it("reads quoted cells and columns in any order", () => {
    const [row] = readOrdersCsv('Customer, Unit_Price,quantity,product,order_date\n"Khan, ""AK"" & Sons",10.50,2,Apple,2026-01-05');
    expect(row!.cells).toEqual(["2026-01-05", 'Khan, "AK" & Sons', "Apple", "2", "10.50"]);
  });

  it.each([
    ["a missing column", `order_date,customer,product,quantity\n${line}`, /must name these columns/],
    ["a company column", `${HEADER},company\n${line},Rival`, /must name these columns/],
    ["the same column twice", `order_date,customer,product,quantity,quantity\n${line}`, /must name these columns/],
    ["no orders", HEADER, /no orders/],
    ["an open quote", `${HEADER}\n2026-01-05,"Ann,Apple,2,10`, /never closed/],
    ["too many rows", [HEADER, ...Array(MAX_ROWS + 1).fill(line)].join("\n"), /501 orders: at most 500/],
    ["too many bytes", `${HEADER}\n${"آ".repeat(20_001)}`, /too large/],
    ["control characters", `${HEADER}\n${line}\u0000`, /control characters/],
  ])("refuses %s", (_name, csv, reason) => {
    expect(() => readOrdersCsv(csv)).toThrow(reason);
  });
});

describe("checking one row", () => {
  const check = (...cells: string[]) => checkRow({ row: 2, cells }, "2026-06-30");
  it("accepts a good row, today included", () => {
    expect(check("2026-06-30", "Ann", "Apple", "10000", "0.05")).toEqual({ row: 2, day: "2026-06-30", customer: "Ann", product: "Apple", quantity: 10000, unitPrice: "0.05" });
  });
  it.each([
    [["2026-02-30", "Ann", "Apple", "1", "1"], /real date/],
    [["05/01/2026", "Ann", "Apple", "1", "1"], /real date/],
    [["2026-07-01", "Ann", "Apple", "1", "1"], /future/],
    [["2026-01-05", "", "Apple", "1", "1"], /customer is empty/],
    [["2026-01-05", "Ann", "Apple", "0", "1"], /quantity/],
    [["2026-01-05", "Ann", "Apple", "1.5", "1"], /quantity/],
    [["2026-01-05", "Ann", "Apple", "1", "-5"], /unit_price/],
    [["2026-01-05", "Ann", "Apple", "1", "Rs 50"], /unit_price/],
    [["2026-01-05", "Ann", "Apple", "1"], /4 column/],
  ])("refuses %j", (cells, reason) => {
    expect(check(...cells)).toMatchObject({ row: 2, reason: expect.stringMatching(reason) });
  });
});

it("cuts rows into messages of 50, each with the tenant envelope", () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ row: i + 2, cells: ["x"] }));
  const messages = messagesFor({ orgId: "o", userId: "u" }, crypto.randomUUID(), rows);
  expect(messages.map((m) => m.rows.length)).toEqual([50, 50, 20]);
  expect(messages.flatMap((m) => m.rows)).toEqual(rows);
  for (const m of messages) expect(m.tenant).toEqual({ orgId: "o", userId: "u", requestId: messages[0]!.tenant.requestId });
});

it("shows row numbers as ranges, and not too many", () => {
  expect(asRanges([2, 3, 4, 9])).toBe("2-4, 9");
  expect(asRanges(Array.from({ length: 40 }, (_, i) => i * 2 + 2))).toMatch(/^2, 4, .*30, and more$/);
});
