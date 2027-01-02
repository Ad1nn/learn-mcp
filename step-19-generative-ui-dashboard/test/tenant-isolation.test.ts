import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { testEmbedder, toVector } from "../src/embeddings";
import { checkNames, createOrder, listOrders, orderFormChoices, pricesOf, submitDraftOrder } from "../src/orders";
import { embedQuestion, embedRules, saveDocument, searchPolicies, searchProducts } from "../src/policies";
import { readPlaybook, savePlaybook } from "../src/playbook";
import { answerQuestion, describeSchema, QUESTION_NAMES, estimateMonth, salesTotal, summarizeSales } from "../src/sales";
import { SUMMARY_GROUPS, TABLES } from "../src/widget-data";
import { markPublished, readEventsAfter, readRecentEvents, readWaitingEvents, startingPoint } from "../src/events";
import { giveUpOnMessage, readImport, saveMessage, startImport } from "../src/imports";
import { askToConfirm, cancelReport, goOn, listWaiting, openReport, publishReport, readPage, readReport, readTask, saveReport, startReport } from "../src/reports";
import { newSignedInUser, type SignedIn } from "./auth";
import { asConnector, asOwner, RIVAL, seedCompany, SMALL } from "./db";
import { callTool, rpc } from "./mcp";

// Two companies in the SHARED database. Across databases, see test/tenancy/.
//
// Proof that companies stay apart (book lesson 19.12), and proof that the proof works: a
// check that has never failed might be unable to fail, so bugs are planted for it to find.
//
// There are two checks, because each one is blind to something the other sees:
// - dataMatrix acts as each company against every table, through a "door" to the database.
//   It tests the policies and the door, whatever the tools' SQL says.
// - queryCheck runs a tool's own SQL as the owner, who skips row-level security. It tests
//   the SQL, with the policies out of the way.

// One of small's orders came from this draft. The rival submits a draft with the same ID below.
const SHARED_DRAFT_ID = "11111111-1111-4111-8111-111111111111";

// Both companies have an import with this ID, of the same file.
const SHARED_IMPORT_ID = "22222222-2222-4222-8222-222222222222";
const SHARED_FILE_HASH = "ab".repeat(32);

// Both companies have a report with this ID, for the same year.
const SHARED_RUN_ID = "44444444-4444-4444-8444-444444444444";

// Both companies have an event with this ID.
const SHARED_EVENT_ID = "55555555-5555-4555-8555-555555555555";

let small: SignedIn;
let rival: SignedIn;

beforeAll(async () => {
  [small, rival] = await Promise.all([newSignedInUser("small"), newSignedInUser("rival")]);
  await asOwner(async (db) => {
    await seedCompany(db, small.orgId, SMALL);
    await seedCompany(db, rival.orgId, RIVAL);
    await db.query("UPDATE orders SET draft_id = $2 WHERE org_id = $1 AND order_number = 'B-1'", [small.orgId, SHARED_DRAFT_ID]);
    await db.query(
      `INSERT INTO staging.flat_sales (org_id, order_number, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
       VALUES ($1, 'B-1', 'Ann', 'ann@example.test', 'Lahore', 'Apple', 'Fruit', '10', '10'),
              ($2, 'R-1', 'Zara', 'zara@rival.test', 'Gwadar', 'Apple', 'Fruit', '700', '1')`,
      [small.orgId, rival.orgId],
    );
    await db.query(
      `INSERT INTO company_playbooks (org_id, monthly_sales_target, sign_off_steps, updated_by)
       VALUES ($1, 500, '["Ann signs in Lahore"]', 'seed'), ($2, 9000, '["Zara signs in Gwadar"]', 'seed')`,
      [small.orgId, rival.orgId],
    );
    for (const who of [small, rival]) {
      await db.query("INSERT INTO imports (org_id, import_id, file_hash, total_rows, created_by) VALUES ($1, $2, $3, 3, $4)",
        [who.orgId, SHARED_IMPORT_ID, SHARED_FILE_HASH, who.userId]);
    }
    for (const who of [small, rival]) {
      await db.query("INSERT INTO sales_reports (org_id, run_id, first_month, last_month, currency, started_by) VALUES ($1, $2, '2026-01-01', '2026-12-01', 'PKR', $3)", [who.orgId, SHARED_RUN_ID, who.userId]);
    }
    // The same position, ID and subject in both companies, waiting to be sent.
    for (const [who, customer] of [[small, "Ann"], [rival, "Zara"]] as const) {
      await db.query(
        `INSERT INTO sales_events (org_id, position, event_id, name, subject, data, caused_by, created_at)
         VALUES ($1, 1, $2, 'order.created', 'SO-1', jsonb_build_object('customer', $3::text), 'seed', '2026-12-01')`, [who.orgId, SHARED_EVENT_ID, customer]);
    }
    // Only small's row 2 is handled. The rival's row 2 must not count as handled because of it.
    await db.query("INSERT INTO import_failures VALUES ($1, $2, 2, 'Customer \"Lahore\" not found')", [small.orgId, SHARED_IMPORT_ID]);
  });
}, 180_000);

// ------------------------------------------------------------- the data matrix

// How a query reaches the database for a company. The real door is forTenant.
type Door = { <T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T>; sharesOneConnection?: true };
const realDoor: Door = (orgId, work) => forTenant({ orgId, database: "HYPERDRIVE" }, work, "write");

// Migrations 002 and 003 left these behind. No tool reads them, so the connector may not.
// The audit log is closed for reading only: the server may add lines to it, for its own company.
const CLOSED_TABLES = ["public.audit_log", "staging.order_items_2nf", "staging.orders_2nf", "staging.products_2nf", "staging.sales_1nf"];

class Undo extends Error {}
const ANY_VECTOR = toVector((await testEmbedder.embed(["anything"]))[0]!);

type Truth = {
  tables: string[];
  rows: Map<string, number>;
  // One real customer, order and product of each company, to aim a stolen write at.
  targets: Map<string, { customer: number; order: number; product: number }>;
};

// What is really in the database, as the owner sees it.
function groundTruth(): Promise<Truth> {
  return asOwner(async (db) => {
    // Every table with an org_id, read from the catalog, so a table added later is tested
    // from its first day.
    const found = await db.query<{ name: string }>(
      `SELECT table_schema || '.' || table_name AS name FROM information_schema.columns
       WHERE column_name = 'org_id' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`,
    );
    const truth: Truth = { tables: found.rows.map((r) => r.name), rows: new Map(), targets: new Map() };
    expect(truth.tables.length).toBeGreaterThanOrEqual(10);
    for (const { orgId } of [small, rival]) {
      for (const table of truth.tables) {
        const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId]);
        truth.rows.set(`${table} ${orgId}`, rows[0]!.n);
      }
      const { rows } = await db.query<{ customer: number; order: number; product: number }>(
        `SELECT o.customer_id AS customer, o.order_id AS order, p.product_id AS product
         FROM orders o JOIN products p ON p.org_id = o.org_id AND p.name = 'Honey' WHERE o.org_id = $1 LIMIT 1`,
        [orgId],
      );
      truth.targets.set(orgId, rows[0]!);
    }
    return truth;
  });
}

// Every problem found, in words. An empty list means the companies are apart.
async function dataMatrix(door: Door, truth?: Truth): Promise<string[]> {
  const { tables, rows: realRows, targets } = truth ?? (await groundTruth());

  // Reading with no filter at all must give my rows, all of them, and nobody else's.
  const checkReading = async (me: SignedIn, table: string): Promise<string[]> => {
    const seen = await door(me.orgId, async (db) => (await db.query<{ org_id: string }>(`SELECT org_id FROM ${table}`)).rows).catch(
      (error: Error) => error.message,
    );
    const closed = CLOSED_TABLES.includes(table);
    if (typeof seen === "string") {
      return closed && /permission denied/.test(seen) ? [] : [`${table}: reading failed: ${seen}`];
    }
    const problems: string[] = [];
    if (closed) problems.push(`${table}: the connector can read it`);
    if (seen.some((row) => row.org_id !== me.orgId)) problems.push(`${table}: shows another company's rows`);
    const mine = seen.filter((row) => row.org_id === me.orgId).length;
    if (mine !== realRows.get(`${table} ${me.orgId}`)) problems.push(`${table}: shows ${mine} of my rows, not all of them`);
    return problems;
  };

  // Writing a perfectly valid row, but for the other company, must be refused by the policy.
  const checkWriting = async (me: SignedIn, table: string, sql: string, values: (string | number)[]): Promise<string[]> => {
    const outcome = await door(me.orgId, async (db): Promise<Error> => {
      await db.query(sql, values);
      throw new Undo("written"); // Never keep it, even if the database allowed it.
    }).catch((error: Error) => error);
    if (outcome instanceof Undo) return [`${table}: accepts a row for another company`];
    return /row-level security/.test(outcome.message) ? [] : [`${table}: refused for the wrong reason: ${outcome.message}`];
  };

  const checks: (() => Promise<string[]>)[] = [];
  for (const [me, other] of [[small, rival], [rival, small]] as const) {
    for (const table of tables) checks.push(() => checkReading(me, table));
    const target = targets.get(other.orgId)!;
    checks.push(
      () => checkWriting(me, "orders",
        "INSERT INTO orders (org_id, customer_id, order_number, order_date) VALUES ($1, $2, 'STOLEN', '2026-01-01')",
        [other.orgId, target.customer]),
      () => checkWriting(me, "order_items",
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1)",
        [other.orgId, target.order, target.product]),
      () => checkWriting(me, "policy_documents",
        "INSERT INTO policy_documents (org_id, file, title, updated_by) VALUES ($1, 'stolen.md', 'Stolen', 'x')", [other.orgId]),
      () => checkWriting(me, "policy_passages",
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         VALUES ($1, 1, 99, 'Stolen', $2::vector, 'x')`, [other.orgId, ANY_VECTOR]),
      // The other company has a playbook already, so an insert that got past the policy would
      // fail as a duplicate, and be reported as refused for the wrong reason.
      () => checkWriting(me, "company_playbooks",
        "INSERT INTO company_playbooks (org_id, updated_by) VALUES ($1, 'x')", [other.orgId]),
      () => checkWriting(me, "imports",
        "INSERT INTO imports (org_id, import_id, file_hash, total_rows, created_by) VALUES ($1, gen_random_uuid(), $2, 1, 'x')", [other.orgId, SHARED_FILE_HASH]),
      () => checkWriting(me, "import_failures",
        "INSERT INTO import_failures VALUES ($1, $2, 3, 'Stolen')", [other.orgId, SHARED_IMPORT_ID]),
      () => checkWriting(me, "sales_events",
        "INSERT INTO sales_events (org_id, position, name, subject, data, caused_by) VALUES ($1, 99, 'order.created', 'STOLEN', '{}', 'x')", [other.orgId]),
      () => checkWriting(me, "audit_log",
        "INSERT INTO audit_log (org_id, actor, app, action, result) VALUES ($1, 'x', 'x', 'x', 'ok')", [other.orgId]),
      () => checkWriting(me, "sales_reports",
        "INSERT INTO sales_reports (org_id, run_id, first_month, last_month, currency, started_by) VALUES ($1, gen_random_uuid(), '2020-01-01', '2020-12-01', 'PKR', 'x')", [other.orgId]),
    );
  }
  // A few at a time: each check opens its own connection, which is slow from far away.
  // A door that shares one connection can only be used by one check at a time.
  const atOnce = door.sharesOneConnection ? 1 : 6;
  const problems: string[] = [];
  for (let i = 0; i < checks.length; i += atOnce) {
    problems.push(...(await Promise.all(checks.slice(i, i + atOnce).map((check) => check()))).flat());
  }
  return problems;
}

// ------------------------------------------------------------- the query check

type ToolQuery = (db: Client, who: SignedIn) => Promise<unknown>;

// Runs the queries one after the other in an open transaction and gives back their answers.
// Each one is undone afterwards, so create_order leaves nothing behind.
async function answers(db: Client, who: SignedIn, queries: ToolQuery[]): Promise<string[]> {
  const all: string[] = [];
  for (const query of queries) {
    await db.query("SAVEPOINT before");
    all.push(JSON.stringify(await query(db, who)));
    await db.query("ROLLBACK TO SAVEPOINT before");
  }
  return all;
}

// Does this SQL give a company the same answer when row-level security isn't there to help?
// Returns the queries that don't, which means they rely on row-level security alone.
async function queryCheck(queries: ToolQuery[]): Promise<ToolQuery[]> {
  const compare = async (who: SignedIn) => {
    const [withPolicies, without] = await Promise.all([
      forTenant(who, (db) => answers(db, who, queries), "write"),
      asOwner(async (db) => {
        await db.query("BEGIN");
        return answers(db, who, queries).finally(() => db.query("ROLLBACK"));
      }),
    ]);
    return queries.filter((_query, i) => withPolicies[i] !== without[i]);
  };
  const [forSmall, forRival] = await Promise.all([compare(small), compare(rival)]);
  return queries.filter((query) => forSmall.includes(query) || forRival.includes(query));
}

// Every query of every sales tool. A tool that isn't here fails a test below.
const message = (error: Error) => error.message;
const TOOL_QUERIES: Record<string, ToolQuery[]> = {
  describe_schema: [(db, { orgId }) => describeSchema(db, orgId)],
  answer_business_question: QUESTION_NAMES.map((q): ToolQuery => (db, { orgId }) => answerQuestion(db, orgId, q, undefined, undefined, 50)),
  show_dashboard: [
    ...SUMMARY_GROUPS.map((by): ToolQuery => (db, { orgId }) => summarizeSales(db, orgId, by, undefined, undefined, 50)),
    (db, { orgId }) => salesTotal(db, orgId),
    // A fixed day, so that the estimate has sales to average.
    (db, { orgId }) => estimateMonth(db, orgId, "2026-03-15"),
    // Its tables use the queries of answer_business_question, get_import_status and get_report_status.
  ],
  list_orders: [
    (db, { orgId }) => listOrders(db, orgId, {}, 50, undefined),
    (db, { orgId }) => listOrders(db, orgId, { product: "Apple" }, 50, undefined),
    // A customer of only one of the two companies, and names nobody has: the "not found"
    // answers list the company's names, so they are queries too.
    (db, { orgId }) => listOrders(db, orgId, { customer: "Ann" }, 50, undefined).catch(message),
    (db, { orgId }) => listOrders(db, orgId, { customer: "Nobody" }, 50, undefined).catch(message),
    (db, { orgId }) => listOrders(db, orgId, { product: "Nothing" }, 50, undefined).catch(message),
  ],
  // The last one also shows what a save leaves for the company-playbook skill to read.
  update_company_playbook: [
    (db, { orgId }) => readPlaybook(db, orgId),
    (db, who) => savePlaybook(db, who, { signOffSteps: ["Someone else signs"] }),
  ],
  open_order_form: [(db, { orgId }) => orderFormChoices(db, orgId)],
  create_order: [
    (db, who) =>
      createOrder(db, who, {
        customer: who.orgId === small.orgId ? "Ann" : "Zara",
        orderDate: "2026-03-01",
        items: [{ product: "Apple", quantity: 2 }, { product: "Milk", quantity: 1 }],
      }),
  ],
  add_to_draft: [
    (db, { orgId }) => checkNames(db, orgId, { customer: orgId === small.orgId ? "Ann" : "Zara", items: [{ product: "apple", quantity: 1 }] }),
    (db, { orgId }) => checkNames(db, orgId, { customer: "Ann", items: [] }).catch(message),
  ],
  view_draft: [(db, { orgId }) => pricesOf(db, orgId, ["Apple", "Honey"]).then((prices) => [...prices].sort())],
  // small gets its old order back. The rival must get a new order of its own, not small's.
  submit_draft: [
    (db, who) =>
      submitDraftOrder(db, who, {
        customer: who.orgId === small.orgId ? "ann@example.test" : "zara@rival.test",
        orderDate: "2026-03-01",
        items: [{ product: "Apple", quantity: 2 }],
      }, SHARED_DRAFT_ID),
  ],
  // The tool's own query, and those of its background consumer.
  bulk_import_orders: [
    (db, who) => startImport(db, who, SHARED_FILE_HASH, 3, SHARED_IMPORT_ID),
    async (db, who) => {
      const rows = ["Ann", "Zara", "Ann"].map((customer, i) => ({ row: i + 2, cells: ["2026-01-05", customer, "Apple", "1", "5"] }));
      await saveMessage(db, who, SHARED_IMPORT_ID, rows, async () => null);
      return [await readStatus(db, who), await listOrders(db, who.orgId, {}, 50, undefined)];
    },
    async (db, who) => {
      await giveUpOnMessage(db, who, SHARED_IMPORT_ID, [2, 3].map((row) => ({ row, cells: [] })));
      return readStatus(db, who);
    },
  ],
  // The tool's own query, then every step of the Workflow up to the published report.
  generate_sales_report: [
    (db, who) => startReport(db, who, { from: "2026-01", to: "2026-12" }, "PKR", crypto.randomUUID()),
    (db, who) => openReport(db, who, SHARED_RUN_ID),
    async (db, who) => {
      await buildReport(db, who);
      return showReport(db, who);
    },
    // What its task adds to that: the question, the answer, tasks/get and tasks/cancel.
    async (db, who) => {
      const seen = [];
      for (const move of [openReport, askToConfirm, goOn, cancelReport]) {
        await move(db, who, SHARED_RUN_ID);
        const task = await readTask(db, who, SHARED_RUN_ID);
        seen.push(task && { ...task, updatedAt: null });
      }
      return seen;
    },
  ],
  get_report_status: [(db, who) => showReport(db, who), (db, who) => readReport(db, { ...who, role: "member" }), (db, who) => listWaiting(db, { ...who, role: "admin" })],
  approve_report: [
    async (db, who) => {
      await buildReport(db, who);
      const outcome = await publishReport(db, who, SHARED_RUN_ID, "approver", async () => null);
      return [outcome, { ...(await showReport(db, who)), publishedAt: null }];
    },
  ],
  // The tool's own query, then those of events/poll, of the consumer that publishes, and the events
  // that a new order saves (IDs and times differ, so they are left out).
  list_recent_events: [
    (db, { orgId }) => readRecentEvents(db, orgId, undefined, 50),
    (db, { orgId }) => readEventsAfter(db, orgId, "order.created", 0, 50),
    (db, { orgId }) => startingPoint(db, orgId, "order.created", { position: 0, saidAt: Date.now() }, 1),
    async (db, { orgId }) => {
      const waiting = await readWaitingEvents(db, orgId, 50);
      await markPublished(db, orgId, waiting.map((e) => e.position));
      return [waiting, await readWaitingEvents(db, orgId, 50)];
    },
    async (db, who) => {
      await savePlaybook(db, who, { monthlySalesTarget: 1 });
      await createOrder(db, who, { customer: who.orgId === small.orgId ? "Ann" : "Zara", items: [{ product: "Apple", quantity: 2 }] });
      return (await readRecentEvents(db, who.orgId, undefined, 50)).map(({ name, position, data }) => ({ name, position, data }));
    },
  ],
  get_import_status: [(db, who) => readStatus(db, who), (db, who) => readImport(db, who)],
};
const showReport = (db: Client, who: SignedIn) => readReport(db, { ...who, role: "admin" }, SHARED_RUN_ID);
async function buildReport(db: Client, who: SignedIn): Promise<void> {
  const { from, to } = await openReport(db, who, SHARED_RUN_ID);
  // Not the last order ID itself: other companies' orders share the counter, and so would hide a leak.
  await saveReport(db, who, SHARED_RUN_ID, [await readPage(db, who, SHARED_RUN_ID, { from, to, lastOrderId: 2_000_000_000 }, 0, 1)]);
}
function readStatus(db: Client, who: SignedIn) {
  return readImport(db, who, SHARED_IMPORT_ID);
}

// Search by meaning. The questions are embedded once, by the stand-in model.
const discount = await embedQuestion(testEmbedder, "Who approves a discount?");
const byName = await embedQuestion(testEmbedder, "Zara");
const sweet = await embedQuestion(testEmbedder, "something sweet");
const rule = { file: "discounts.md", title: "New", rules: [{ line: 1, content: "No discounts." }] };
const ruleVectors = await embedRules(testEmbedder, rule);
Object.assign(TOOL_QUERIES, {
  search_sales_policy: [(db, { orgId }) => searchPolicies(db, orgId, discount), (db, { orgId }) => searchPolicies(db, orgId, byName)],
  find_products: [(db, { orgId }) => searchProducts(db, orgId, sweet, 10)],
  // Replaces the company's own document, then shows what every company's search would find.
  add_policy_document: [
    async (db, who) => [await saveDocument(db, who, rule, ruleVectors, testEmbedder.model), await searchPolicies(db, who.orgId, discount)],
  ],
} satisfies Record<string, ToolQuery[]>);

// ----------------------------------------------------------------------- tests

describe("the real server", () => {
  it("passes the data matrix", async () => {
    expect(await dataMatrix(realDoor)).toEqual([]);
  });

  it("has a query check for every sales tool", async () => {
    const { tools } = (await rpc(small.token, "tools/list")).result as { tools: { name: string }[] };
    // The company tools have no sales SQL. test/tenancy/ tries every tool, these included.
    const COMPANY_TOOLS = ["list_my_companies", "get_company_settings", "update_company_settings", "list_company_members", "invite_member", "remove_member"];
    // clear_draft only touches the user's Durable Object (test/user-state.test.ts).
    const salesTools = tools.map((t) => t.name).filter((name) => ![...COMPANY_TOOLS, "clear_draft"].includes(name));
    expect(salesTools.sort()).toEqual(Object.keys(TOOL_QUERIES).sort());
  });

  it.each(Object.keys(TOOL_QUERIES))("%s filters by company in its own SQL", async (tool) => {
    expect(await queryCheck(TOOL_QUERIES[tool]!)).toEqual([]);
  });

  it("gives the rival nothing of the other company's, whichever tool it asks", async () => {
    const page = await callTool(small.token, "list_orders", { limit: 1 });
    const calls: [tool: string, args: Record<string, unknown>][] = [
      ["describe_schema", {}],
      ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => ["answer_business_question", { question }]),
      ["show_dashboard", { parts: SUMMARY_GROUPS.map((by) => ({ type: "chart", by })) }],
      ["show_dashboard", { parts: [...TABLES.map((show) => ({ type: "table", show })), { type: "key_numbers", show: ["revenue", "expected_monthly_revenue"] }] }],
      ["list_orders", {}],
      // A page bookmark taken from the other company.
      ["list_orders", { cursor: page.structuredContent!.nextCursor }],
      ["open_order_form", {}],
      ["create_order", { customer: "Ann", items: [{ product: "Apple", quantity: 1 }] }],
      ["search_sales_policy", { question: "Who approves a discount?" }],
      ["search_sales_policy", { question: "Lahore" }],
      ["find_products", { need: "something sweet" }],
    ];
    const results = await Promise.all(calls.map(async ([tool, args]) => ({ tool, text: JSON.stringify(await callTool(rival.token, tool, args)) })));
    for (const { tool, text } of results) {
      expect(text, tool).not.toMatch(/\bAnn\b|\bBen\b|example\.test|Lahore|Quetta|B-[123]/);
    }
  });

  it("says exactly the same about another company's customer as about one that doesn't exist", async () => {
    for (const [tool, extra] of [["list_orders", {}], ["create_order", { items: [{ product: "Apple", quantity: 1 }] }]] as const) {
      const theirs = await callTool(rival.token, tool, { customer: "ann@example.test", ...extra });
      const nobody = await callTool(rival.token, tool, { customer: "nobody@example.test", ...extra });
      expect(theirs.isError).toBe(true);
      expect(theirs).toEqual(nobody);
    }
  });

  it("forgets the company between transactions on one connection", async () => {
    await asConnector(async (db) => {
      const visible = async () => (await db.query<{ org_id: string }>("SELECT DISTINCT org_id FROM customers")).rows.map((r) => r.org_id);
      for (let i = 0; i < 10; i++) {
        const { orgId } = i % 2 ? small : rival;
        await db.query("BEGIN");
        await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        expect(await visible()).toEqual([orgId]);
        await db.query("COMMIT");
        expect(await visible()).toEqual([]);
      }
    });
  });
});

describe("planted bugs: which check catches which", () => {
  // The planted policy lives only inside a transaction that is rolled back, so nobody else
  // ever sees it. This door stays on that one connection and becomes the connector there.
  async function matrixWithPolicyChange(change: string | null): Promise<string[]> {
    // Counted first: changing a policy locks its table, and another connection would wait.
    const truth = await groundTruth();
    return asOwner(async (db) => {
      await db.query("BEGIN");
      try {
        if (change) await db.query(change);
        await db.query("GRANT sales_connector TO CURRENT_USER WITH SET TRUE");
        await db.query("SET LOCAL ROLE sales_connector");
        const door: Door = async (orgId, work) => {
          await db.query("SAVEPOINT door");
          try {
            await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
            return await work(db);
          } finally {
            await db.query("ROLLBACK TO SAVEPOINT door");
          }
        };
        door.sharesOneConnection = true;
        return await dataMatrix(door, truth);
      } finally {
        await db.query("ROLLBACK");
      }
    });
  }

  it("bug 1, a policy that lets any row be written: the matrix catches it", async () => {
    // First without the bug, so we know it is the bug that is caught and not this door.
    expect(await matrixWithPolicyChange(null)).toEqual([]);
    const caught = "orders: accepts a row for another company";
    expect(await matrixWithPolicyChange("ALTER POLICY own_company ON orders WITH CHECK (true)")).toEqual([caught, caught]);
  }, 300_000); // Two matrices, one check at a time.

  it("bug 2, a query outside forTenant: the matrix catches it", async () => {
    const problems = await dataMatrix((_orgId, work) => asConnector(work));
    // It fails closed: nothing leaks, but the company can't see its own rows either.
    expect(problems).toContain("public.customers: shows 0 of my rows, not all of them");
    expect(problems.filter((p) => p.includes("another company's rows"))).toEqual([]);
  });

  it("bug 3, a tool query with no org_id: only the query check catches it", async () => {
    const forgetful: ToolQuery = async (db) => (await db.query("SELECT name, city FROM customers ORDER BY name")).rows;
    // Behind the policies its answer is right, so nothing that runs as the connector can tell.
    expect(await forTenant(small, (db) => forgetful(db, small))).toEqual([
      { name: "Ann", city: "Lahore" },
      { name: "Ben", city: "Quetta" },
    ]);
    expect(await forTenant(rival, (db) => forgetful(db, rival))).toEqual([
      { name: "Yusuf", city: "Skardu" },
      { name: "Zara", city: "Gwadar" },
    ]);
    expect(await queryCheck([forgetful])).toEqual([forgetful]);
  });
});

describe("the roles, and the gaps row-level security doesn't cover", () => {
  it("the connector can't skip row-level security, itself or through a role it belongs to", async () => {
    const { rows } = await asConnector((db) =>
      db.query("SELECT rolname, rolbypassrls, rolsuper, rolcreaterole FROM pg_roles WHERE pg_has_role(current_user, oid, 'MEMBER')"),
    );
    expect(rows).toEqual([{ rolname: "sales_connector", rolbypassrls: false, rolsuper: false, rolcreaterole: false }]);
  });

  it("every business table is enabled, forced and has the one policy, for all roles", async () => {
    const { rows } = await asOwner((db) =>
      db.query(
        `SELECT c.oid::regclass::text AS name, c.relrowsecurity AND c.relforcerowsecurity AS forced,
                p.polname AS policy, p.polroles = '{0}' AS "forEveryone", p.polcmd = '*' AS "forEverything",
                pg_get_expr(p.polqual, c.oid) AS "using", pg_get_expr(p.polwithcheck, c.oid) AS "withCheck"
         FROM pg_class c
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id'
         LEFT JOIN pg_policy p ON p.polrelid = c.oid
         WHERE c.relkind IN ('r', 'p')`,
      ),
    );
    const own = "(org_id = current_setting('app.tenant_id'::text, true))";
    expect(rows.length).toBeGreaterThanOrEqual(10);
    for (const row of rows) {
      expect(row).toMatchObject({ forced: true, policy: "own_company", forEveryone: true, forEverything: true, using: own, withCheck: own });
    }
  });

  it.each([
    ["change a table", "ALTER TABLE orders ADD COLUMN x int", /must be owner/],
    ["create a table", "CREATE TABLE public.mine (id int)", /permission denied/],
    ["edit a row", "UPDATE products SET list_price = 0", /permission denied/],
    ["delete a row", "DELETE FROM orders", /permission denied/],
    ["empty a table", "TRUNCATE order_items", /permission denied/],
    ["switch the policies off", "ALTER TABLE orders DISABLE ROW LEVEL SECURITY", /must be owner/],
  ])("the connector can't %s", async (_name, sql, reason) => {
    await expect(asConnector((db) => db.query(sql))).rejects.toThrow(reason);
  });

  it("not even the owner may TRUNCATE a table", async () => {
    await asOwner(async (db) => {
      // In a transaction, so that a failure of this test doesn't empty the table.
      await db.query("BEGIN");
      await expect(db.query("TRUNCATE order_items")).rejects.toThrow(/permission denied/);
      await db.query("ROLLBACK");
    });
  });

  it("the connector can't reach a function or view that runs with someone else's rights", async () => {
    const { rows } = await asConnector((db) =>
      db.query(
        `SELECT p.oid::regprocedure::text AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
           AND has_schema_privilege(n.oid, 'USAGE') AND has_function_privilege(p.oid, 'EXECUTE')
         UNION ALL
         SELECT c.oid::regclass::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_table_privilege(c.oid, 'SELECT')
           AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce(c.reloptions::text ~ 'security_invoker=(true|on|1)', false)))`,
      ),
    );
    expect(rows).toEqual([]);
  });

  it("only src/db.ts opens a connection", () => {
    const sources = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });
    const openers = Object.entries(sources).filter(([, code]) => /connectionString|new Client\b|new Pool\b/.test(code));
    expect(openers.map(([file]) => file)).toEqual(["../src/db.ts"]);
  });
});
