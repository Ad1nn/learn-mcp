import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { readOrdersCsv } from "../src/csv";
import { forTenant } from "../src/db";
import { hashRows, messagesFor, readImport, startImport, type ImportMessage } from "../src/imports";
import worker from "../src/index";
import { newSignedInUser, type SignedIn } from "./auth";
import { asOwner, RIVAL, seedCompany, SMALL } from "./db";
import { callTool, type ToolResult } from "./mcp";

// The background half, with real SQL. Most tests hand messages to the consumer themselves, so
// they decide what arrives, how often and in which order. The last part uses the real queue.

const QUEUE = "learn-mcp-step-19-dev-order-imports";
const HEADER = "order_date,customer,product,quantity,unit_price";

let ann: SignedIn; // Her company is SMALL.
let rival: SignedIn;
beforeAll(async () => {
  [ann, rival] = await Promise.all([newSignedInUser("ann"), newSignedInUser("rival")]);
  await asOwner(async (db) => {
    await seedCompany(db, ann.orgId, SMALL);
    await seedCompany(db, rival.orgId, RIVAL);
  });
}, 180_000);

// A new company of its own, for tests that remove people or break things.
async function newCompany(label: string): Promise<SignedIn> {
  const who = await newSignedInUser(label);
  await asOwner((db) => seedCompany(db, who.orgId, SMALL));
  return who;
}

let day = 0;
// Each file gets its own dates, so no two tests send the same file by accident.
const goodLines = (n: number, customer = "Ann") => {
  const date = new Date(Date.UTC(2020, 0, 1 + day++)).toISOString().slice(0, 10);
  return Array.from({ length: n }, (_, i) => `${date},${customer},Apple,${i + 1},7.25`);
};

// What the tool does, except that it returns the messages instead of queueing them.
async function start(who: SignedIn, lines: string[]): Promise<{ importId: string; messages: ImportMessage[] }> {
  const rows = readOrdersCsv([HEADER, ...lines].join("\n"));
  const hash = await hashRows(rows);
  const { importId } = await forTenant(who, (db) => startImport(db, who, hash, rows.length, crypto.randomUUID()), "write");
  return { importId, messages: messagesFor(who, importId, rows) };
}

// Hands messages to the Worker's queue() handler, as Cloudflare does, and says what it did.
async function deliver(messages: unknown[], queue = QUEUE, attempts = 1): Promise<{ acked: number; retried: number }> {
  const batch = createMessageBatch(queue, messages.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts, body })));
  const ctx = createExecutionContext();
  await worker.queue(batch);
  const result = await getQueueResult(batch, ctx);
  return { acked: result.explicitAcks.length, retried: result.retryMessages.length };
}

const statusOf = async (who: SignedIn, importId: string) => (await forTenant(who, (db) => readImport(db, who, importId)))!;
const ordersOf = async (who: SignedIn, importId: string) =>
  (await asOwner((db) => db.query<{ row: number; number: string; day: string; quantity: number; price: string; by: string }>(
    `SELECT o.import_row AS row, o.order_number AS number, o.order_date::text AS day, i.quantity, i.unit_price::text AS price, o.created_by AS by
     FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1 AND o.import_id = $2 ORDER BY o.import_row`, [who.orgId, importId]))).rows;

const removePerson = (who: SignedIn) => env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(who.userId, who.orgId).run();
const setRole = (who: SignedIn, role: string) =>
  env.AUTH_DB.prepare("UPDATE member SET role = ?1 WHERE userId = ?2 AND organizationId = ?3").bind(role, who.userId, who.orgId).run();

describe("saving rows", () => {
  it("saves the good rows at the file's price, and reports each bad row with its reason", async () => {
    const { importId, messages } = await start(ann, [
      "2026-01-05,ann,APPLE,3,7.25",
      "2026-01-06,Nobody,Apple,1,5",
      "2026-13-01,Ann,Apple,1,5",
      "2026-01-07,ben@example.test,Honey,1,80",
      "2026-01-08,Ann,Gold,1,5",
      "2026-01-09,nobody,Apple,lots,5",
      "2026-01-10,Zara,Apple,1,5", // The rival's customer: here she doesn't exist.
    ]);
    expect(await deliver(messages)).toEqual({ acked: 1, retried: 0 });
    expect(await ordersOf(ann, importId)).toEqual([
      { row: 2, number: "SO-1001", day: "2026-01-05", quantity: 3, price: "7.25", by: ann.userId },
      { row: 5, number: "SO-1002", day: "2026-01-07", quantity: 1, price: "80.00", by: ann.userId },
    ]);
    expect(await statusOf(ann, importId)).toMatchObject({
      status: "finished", totalRows: 7, rowsDone: 2, rowsFailed: 5, rowsWaiting: 0, moreReasons: 0,
      failures: expect.arrayContaining([
        { reason: 'Customer "Nobody" not found', count: 1, rows: "3" },
        { reason: "order_date is not a real date written as YYYY-MM-DD", count: 1, rows: "4" },
        { reason: 'Product "Gold" not found', count: 1, rows: "6" },
        { reason: "quantity is not a whole number from 1 to 10000", count: 1, rows: "7" },
        { reason: 'Customer "Zara" not found', count: 1, rows: "8" },
      ]),
    });
  });

  it("a message delivered twice, or twice at the same moment, changes nothing the second time", async () => {
    const { importId, messages } = await start(ann, [...goodLines(4), "2026-01-06,Nobody,Apple,1,5"]);
    await Promise.all([deliver(messages), deliver(messages)]);
    const once = { orders: await ordersOf(ann, importId), status: await statusOf(ann, importId) };
    expect(once.status).toMatchObject({ status: "finished", rowsDone: 4, rowsFailed: 1 });
    expect(await deliver(messages)).toEqual({ acked: 1, retried: 0 });
    expect({ orders: await ordersOf(ann, importId), status: await statusOf(ann, importId) }).toEqual(once);
  });
});

describe("authority at run time: the person is checked again before every message", () => {
  it.each([
    ["removed from the company", removePerson, /no longer in the company/],
    ["demoted to member", (who: SignedIn) => setRole(who, "member"), /no longer an admin/],
  ])("someone %s mid-import: the remaining batches are refused, not written", async (_name, loseTheRight, reason) => {
    const who = await newCompany("leaver");
    const { importId, messages } = await start(who, goodLines(120));
    expect(messages).toHaveLength(3);
    await deliver([messages[0]]);
    expect(await statusOf(who, importId)).toMatchObject({ status: "running", rowsDone: 50, rowsWaiting: 70 });

    await loseTheRight(who);
    expect(await deliver([messages[1]])).toEqual({ acked: 1, retried: 0 });
    expect(await ordersOf(who, importId)).toHaveLength(50);
    // Having the right again doesn't restart it.
    await setRole(who, "admin");
    await deliver([messages[2]]);
    expect(await ordersOf(who, importId)).toHaveLength(50);
    expect(await statusOf(who, importId)).toMatchObject({
      status: "refused", rowsDone: 50, rowsFailed: 70, rowsWaiting: 0,
      failures: [{ reason: expect.stringMatching(reason), count: 70, rows: "52-121" }],
    });
  });
});

describe("an import can't write into another company", () => {
  const importedRows = (who: SignedIn) =>
    asOwner(async (db) => (await db.query<{ n: number }>(
      "SELECT (SELECT count(*) FROM orders WHERE org_id = $1 AND import_id IS NOT NULL)::int + (SELECT count(*) FROM import_failures WHERE org_id = $1)::int AS n",
      [who.orgId])).rows[0]!.n);

  it("drops a message whose envelope and import don't belong together", async () => {
    const { importId, messages: [message] } = await start(ann, goodLines(2));
    const before = await importedRows(rival);
    const forged = [
      { ...message!, tenant: { ...message!.tenant, orgId: rival.orgId, userId: rival.userId } },
      { ...message!, tenant: { ...message!.tenant, orgId: rival.orgId } },
      { ...message!, tenant: { ...message!.tenant, userId: rival.userId } },
    ];
    expect(await deliver(forged)).toEqual({ acked: 3, retried: 0 });
    expect(await deliver(forged, `${QUEUE}-dlq`)).toEqual({ acked: 3, retried: 0 });
    expect(await importedRows(rival)).toBe(before);
    expect(await statusOf(ann, importId)).toMatchObject({ rowsDone: 0, rowsFailed: 0, rowsWaiting: 2 });
  });

  it("drops a message with no envelope, or with extra fields", async () => {
    const { messages: [message] } = await start(ann, goodLines(1));
    const { tenant: _tenant, ...bare } = message!;
    expect(await deliver([bare, { ...message, role: "admin" }, "hello"])).toEqual({ acked: 3, retried: 0 });
  });

  it("shows an import only to the person who started it", async () => {
    const { importId } = await start(ann, goodLines(1));
    const theirs = await callTool(rival.token, "get_import_status", { importId });
    expect(theirs.isError).toBe(true);
    expect(theirs).toEqual(await callTool(rival.token, "get_import_status", { importId: crypto.randomUUID() }));
  });
});

describe("when the database can't be reached", () => {
  it("retries, and after the last try the dead-letter consumer finishes the import", async () => {
    const who = await newCompany("unlucky");
    const { importId, messages } = await start(who, goodLines(60));
    await deliver([messages[0]]);
    // From here on nobody can tell where this company's data is, so every try fails.
    await asOwner((db) => db.query("INSERT INTO tenants VALUES ($1, 'enterprise', 'HYPERDRIVE_GONE')", [who.orgId]));
    expect(await deliver([messages[1]])).toEqual({ acked: 0, retried: 1 });
    expect(await deliver([messages[1]], `${QUEUE}-dlq`, 4)).toEqual({ acked: 0, retried: 1 });
    await asOwner((db) => db.query("DELETE FROM tenants WHERE org_id = $1", [who.orgId]));

    // Both messages land here, but the first one's rows were saved, and stay saved.
    expect(await deliver(messages, `${QUEUE}-dlq`)).toEqual({ acked: 2, retried: 0 });
    const status = await statusOf(who, importId);
    expect(status).toMatchObject({ status: "finished", rowsDone: 50, rowsFailed: 10, failures: [{ reason: expect.stringMatching(/tried several times/), rows: "52-61" }] });
    // A late copy on the main queue doesn't turn reported failures into orders.
    await deliver(messages);
    expect(await statusOf(who, importId)).toEqual(status);
  });

  it("one failing message doesn't hold back the others in its batch", async () => {
    const lost = await newCompany("lost");
    const [bad, good] = [await start(lost, goodLines(1)), await start(ann, goodLines(1))];
    await asOwner((db) => db.query("INSERT INTO tenants VALUES ($1, 'enterprise', 'HYPERDRIVE_GONE')", [lost.orgId]));
    expect(await deliver([...bad.messages, ...good.messages])).toEqual({ acked: 1, retried: 1 });
    expect(await statusOf(ann, good.importId)).toMatchObject({ rowsDone: 1 });
  });
});

describe("through the tools and the real queue", () => {
  const ok = (result: ToolResult) => {
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return result.structuredContent!;
  };
  const importFile = (lines: string[], who = ann) => callTool(who.token, "bulk_import_orders", { csv: [HEADER, ...lines].join("\n") });

  it("answers with an ID, and the import finishes by itself", async () => {
    const lines = [...goodLines(55), "2026-01-06,Nobody,Apple,1,5"];
    const started = ok(await importFile(lines));
    expect(started).toMatchObject({ outcome: "started", rows: 56 });
    await expect.poll(async () => ok(await callTool(ann.token, "get_import_status", {})), { timeout: 60_000, interval: 2_000 })
      .toMatchObject({ importId: started.importId, status: "finished", rowsDone: 55, rowsFailed: 1 });

    // The same file again, as when the model repeats a call whose answer was lost.
    expect(ok(await importFile(lines))).toEqual({ importId: started.importId, outcome: "already_imported", rows: 56 });
    expect(await ordersOf(ann, started.importId as string)).toHaveLength(55);
  });

  it("the same file picks up an import that never reached the queue", async () => {
    const lines = goodLines(2);
    const { importId } = await start(ann, lines); // Saved, but nothing was queued.
    expect(ok(await importFile(lines))).toMatchObject({ importId, outcome: "continued" });
    await expect.poll(() => statusOf(ann, importId), { timeout: 60_000, interval: 2_000 }).toMatchObject({ status: "finished", rowsDone: 2 });
  });

  it("a file that saved nothing can be sent again after the cause is fixed", async () => {
    const lines = ["2026-01-06,Newcomer,Apple,1,5"];
    const first = await start(ann, lines);
    await deliver(first.messages);
    expect((await start(ann, lines)).importId).not.toBe(first.importId);
  });

  it("refuses a member, and a file with a company column", async () => {
    const member = await newCompany("member");
    await setRole(member, "member");
    expect((await importFile(goodLines(1), member)).content[0]!.text).toContain("Forbidden (403)");
    const aimed = await callTool(ann.token, "bulk_import_orders", { csv: `${HEADER},company\n2026-01-05,Ann,Apple,1,5,${rival.orgId}` });
    expect(aimed.isError).toBe(true);
    expect(aimed.content[0]!.text).toContain("must name these columns");
  });
});
