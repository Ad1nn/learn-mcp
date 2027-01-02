import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { BACKGROUND, saveAudit } from "./audit";
import { findRole } from "./auth";
import { IMPORT_COLUMNS, type CsvRow } from "./csv";
import { forTenant } from "./db";
import { announceEvents } from "./event-delivery";
import { logProblem, observeJob } from "./observe";
import { insertImportedOrders, type ImportedOrder } from "./orders";
import { tenantEnvelope, tenantEnvelopeSchema, tenantFromEnvelope, type TenantContext } from "./tenant";
import { oneLine } from "./untrusted";

// Bulk imports. The tool (import-tools.ts) is the PRODUCER: it saves an import, cuts the rows
// into messages and puts them on a queue. The CONSUMER here saves them later, in the background.
//
// A queue delivers each message AT LEAST once, so everything here must be safe to run twice.

type Who = Pick<TenantContext, "orgId" | "userId">;

// ----------------------------------------------------------------- the message

export const ROWS_PER_MESSAGE = 50;

const importMessageSchema = z.strictObject({
  // Whom the work is for, copied from the verified token when the import started.
  tenant: tenantEnvelopeSchema,
  importId: z.uuid(),
  rows: z.array(z.strictObject({ row: z.number().int().min(2), cells: z.array(z.string()) })).min(1).max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof importMessageSchema>;

export function messagesFor(who: Who, importId: string, rows: CsvRow[]): ImportMessage[] {
  const tenant = tenantEnvelope(who);
  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) messages.push({ tenant, importId, rows: rows.slice(i, i + ROWS_PER_MESSAGE) });
  return messages;
}

// ---------------------------------------------------------- starting an import

export type StartedImport = { importId: string; outcome: "started" | "continued" | "already_imported"; startedByYou: boolean };

export async function hashRows(rows: CsvRow[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(rows)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const FILE_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('import_file:' || $1 || ':' || $2, 0))`;
const SAME_FILE_SQL = `
  SELECT i.import_id AS "importId", i.status, i.created_by AS "createdBy", i.total_rows AS total,
         (SELECT count(*)::int FROM orders o WHERE o.org_id = $1 AND o.import_id = i.import_id) AS done,
         (SELECT count(*)::int FROM import_failures f WHERE f.org_id = $1 AND f.import_id = i.import_id) AS failed
  FROM imports i WHERE i.org_id = $1 AND i.file_hash = $2 ORDER BY i.created_at DESC, i.import_id LIMIT 1`;

// Records a new import, or finds the one this file already has. The model may call the tool
// again after a lost answer, and that must not record every order twice.
export async function startImport(db: Client, who: Who, fileHash: string, totalRows: number, newId: string): Promise<StartedImport> {
  // Two calls with the same file at the same moment: the second waits, then finds the first's.
  await db.query(FILE_LOCK_SQL, [who.orgId, fileHash]);
  const { rows } = await db.query<{ importId: string; status: string; createdBy: string; total: number; done: number; failed: number }>(
    SAME_FILE_SQL, [who.orgId, fileHash]);
  const same = rows[0];
  if (same) {
    const startedByYou = same.createdBy === who.userId;
    const waiting = same.status === "running" && same.done + same.failed < same.total;
    // Still waiting: the tool queues the rows again, in case the first try never reached the
    // queue. Rows already handled are skipped, so this is harmless.
    if (waiting) return { importId: same.importId, outcome: "continued", startedByYou };
    if (same.done > 0) return { importId: same.importId, outcome: "already_imported", startedByYou };
    // It ended without saving anything, so there is nothing to duplicate: start afresh.
  }
  await db.query("INSERT INTO imports (org_id, import_id, file_hash, total_rows, created_by) VALUES ($1, $2, $3, $4, $5)",
    [who.orgId, newId, fileHash, totalRows, who.userId]);
  return { importId: newId, outcome: "started", startedByYou: true };
}

// ------------------------------------------------------------ checking the rows

type RowFailure = { row: number; reason: string };
type CheckedRow = { row: number; day: string; customer: string; product: string; quantity: number; unitPrice: string };

// Names go into the reasons people read, so keep them short, and on one line.
const quote = (raw: string) => {
  const text = oneLine(raw);
  return `"${text.length > 60 ? `${text.slice(0, 60)}...` : text}"`;
};

// Checks one row by itself. Returns the reason if the row is bad.
export function checkRow({ row, cells }: CsvRow, today: string): CheckedRow | RowFailure {
  const bad = (reason: string): RowFailure => ({ row, reason });
  if (cells.length !== IMPORT_COLUMNS.length) return bad(`The row has ${cells.length} column(s) instead of ${IMPORT_COLUMNS.length}`);
  const [day, customer, product, quantity, unitPrice] = cells as [string, string, string, string, string];
  if (!z.iso.date().safeParse(day).success) return bad("order_date is not a real date written as YYYY-MM-DD");
  if (day > today) return bad("order_date is in the future");
  if (!customer) return bad("customer is empty");
  if (!product) return bad("product is empty");
  if (!/^\d{1,5}$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > 10_000) return bad("quantity is not a whole number from 1 to 10000");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(unitPrice)) return bad("unit_price is not a plain number such as 1250 or 1250.50");
  return { row, day, customer, product, quantity: Number(quantity), unitPrice };
}

const TODAY_SQL = `SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS today`;
const CUSTOMERS_SQL = `
  SELECT a.name AS asked, c.customer_id AS id FROM unnest($2::text[]) AS a(name)
  JOIN customers c ON c.org_id = $1 AND (lower(c.name) = lower(a.name) OR lower(c.email) = lower(a.name))`;
// As in create_order: if "honey" and "Honey" both exist, the exact spelling wins.
const PRODUCTS_SQL = `
  SELECT DISTINCT ON (a.name) a.name AS asked, p.product_id AS id FROM unnest($2::text[]) AS a(name)
  JOIN products p ON p.org_id = $1 AND lower(p.name) = lower(a.name)
  ORDER BY a.name, (p.name = a.name) DESC, p.product_id`;

// Looks up all names of a message in two queries, instead of two for each of its 50 rows.
async function checkRows(db: Client, orgId: string, rows: CsvRow[]): Promise<{ good: ImportedOrder[]; bad: RowFailure[] }> {
  const { today } = (await db.query<{ today: string }>(TODAY_SQL)).rows[0]!;
  const good: ImportedOrder[] = [];
  const bad: RowFailure[] = [];
  const checked: CheckedRow[] = [];
  for (const row of rows) {
    const result = checkRow(row, today);
    if ("reason" in result) bad.push(result);
    else checked.push(result);
  }
  const ask = async (sql: string, names: string[]) =>
    (await db.query<{ asked: string; id: number }>(sql, [orgId, [...new Set(names)]])).rows;
  const customers = Map.groupBy(await ask(CUSTOMERS_SQL, checked.map((r) => r.customer)), (r) => r.asked);
  const products = new Map((await ask(PRODUCTS_SQL, checked.map((r) => r.product))).map((r) => [r.asked, r.id]));
  for (const { customer, product, ...rest } of checked) {
    const matches = customers.get(customer) ?? [];
    const productId = products.get(product);
    if (matches.length === 0) bad.push({ row: rest.row, reason: `Customer ${quote(customer)} not found` });
    else if (matches.length > 1) bad.push({ row: rest.row, reason: `More than one customer is called ${quote(customer)}: use the email address` });
    else if (productId === undefined) bad.push({ row: rest.row, reason: `Product ${quote(product)} not found` });
    else good.push({ ...rest, customerId: matches[0]!.id, productId });
  }
  return { good, bad };
}

// ------------------------------------------------------------ saving a message

// The message names an import that this person didn't start in this company. Trying again
// can't change that.
class UnknownImport extends Error {}

const IMPORT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('import:' || $1 || ':' || $2, 0))`;
const HANDLED_SQL = `
  SELECT import_row AS row FROM orders WHERE org_id = $1 AND import_id = $2 AND import_row = ANY($3::int[])
  UNION ALL SELECT import_row FROM import_failures WHERE org_id = $1 AND import_id = $2 AND import_row = ANY($3::int[])`;
const FAILURES_SQL = `
  INSERT INTO import_failures (org_id, import_id, import_row, reason)
  SELECT $1, $2, t.row, t.reason FROM unnest($3::int[], $4::text[]) AS t(row, reason)`;

// Locks the import, and returns the rows of the message that nobody has handled yet. For a
// message that arrives a second time, that is none of them.
async function openMessage(db: Client, who: Who, importId: string, rows: CsvRow[]): Promise<{ refusedBecause: string | null; left: CsvRow[] }> {
  await db.query(IMPORT_LOCK_SQL, [who.orgId, importId]);
  const found = await db.query<{ reason: string | null }>(
    "SELECT reason FROM imports WHERE org_id = $1 AND import_id = $2 AND created_by = $3", [who.orgId, importId, who.userId]);
  if (!found.rows[0]) throw new UnknownImport();
  const { rows: handled } = await db.query<{ row: number }>(HANDLED_SQL, [who.orgId, importId, rows.map((r) => r.row)]);
  const done = new Set(handled.map((r) => r.row));
  return { refusedBecause: found.rows[0].reason, left: rows.filter((r) => !done.has(r.row)) };
}

async function saveFailures(db: Client, who: Who, importId: string, failures: RowFailure[]): Promise<void> {
  if (failures.length === 0) return;
  await db.query(FAILURES_SQL, [who.orgId, importId, failures.map((f) => f.row), failures.map((f) => f.reason)]);
}

// Handles one message in one transaction: every row ends as an order or as a failure with a
// reason, or, if anything goes wrong, nothing is saved and the message is tried again.
// whyNotAllowed asks whether the person may STILL import, and is called just before saving.
export async function saveMessage(
  db: Client, who: Who, importId: string, rows: CsvRow[], whyNotAllowed: () => Promise<string | null>,
): Promise<"saved" | "refused" | "nothing"> {
  const { refusedBecause, left } = await openMessage(db, who, importId, rows);
  if (left.length === 0) return "nothing";
  const refuse = async (reason: string) => {
    await saveFailures(db, who, importId, left.map(({ row }) => ({ row, reason })));
    return "refused" as const;
  };
  // Once refused, always refused: being invited back doesn't restart half an import.
  if (refusedBecause) return refuse(refusedBecause);

  const { good, bad } = await checkRows(db, who.orgId, left);
  const reason = await whyNotAllowed();
  if (reason) {
    await db.query("UPDATE imports SET status = 'refused', reason = $3 WHERE org_id = $1 AND import_id = $2", [who.orgId, importId, reason]);
    return refuse(reason);
  }
  await saveFailures(db, who, importId, bad);
  await insertImportedOrders(db, who, importId, good);
  return "saved";
}

// For a message that failed on every try.
export async function giveUpOnMessage(db: Client, who: Who, importId: string, rows: CsvRow[]): Promise<void> {
  const { refusedBecause, left } = await openMessage(db, who, importId, rows);
  const reason = refusedBecause ?? "The server tried several times and could not save this row";
  await saveFailures(db, who, importId, left.map(({ row }) => ({ row, reason })));
}

// -------------------------------------------------------------- the consumers

// The role is read from the sign-in database now, not taken from the message: the person may
// have been removed or demoted since they started the import.
async function whyMayNotImport(who: Who): Promise<string | null> {
  const role = await findRole(env, who.userId, who.orgId);
  if (role === "admin") return null;
  return role ? "Refused: the person who started this import is no longer an admin of the company"
    : "Refused: the person who started this import is no longer in the company";
}

// Cloudflare calls this (from index.ts) with a few messages from one of the two queues.
export async function consumeImports(batch: MessageBatch): Promise<void> {
  const deadLetters = batch.queue.endsWith("-dlq");
  // One after another: messages of one import would only wait for each other's lock.
  for (const message of batch.messages) {
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      // Only our own tool writes to this queue, so this is a bug. No retry can repair it.
      logProblem("Dropped a malformed queue message", undefined, { queue: batch.queue, messageId: message.id });
      message.ack();
      continue;
    }
    const { tenant, importId, rows } = parsed.data;
    const { orgId, userId, requestId } = tenant;
    await observeJob("queue_message", "import.save_rows", { requestId, orgId, userId, queue: batch.queue, attempt: message.attempts, rows: rows.length }, async () => {
      try {
        const who = await tenantFromEnvelope(tenant);
        const outcome = await forTenant(
          who,
          (db) => deadLetters ? giveUpOnMessage(db, who, importId, rows).then(() => "nothing" as const) : saveMessage(db, who, importId, rows, () => whyMayNotImport(who)),
          "write",
        );
        if (outcome === "saved" || outcome === "refused") {
          await saveAudit(who, { actor: who.userId, app: BACKGROUND, action: "import.save_rows", result: outcome === "saved" ? "ok" : "refused" });
        }
        // The rows may have brought a month to its sales target.
        if (!deadLetters) await announceEvents(who);
        message.ack();
        return deadLetters ? "gave_up" : outcome;
      } catch (error) {
        if (error instanceof UnknownImport) {
          logProblem("Dropped a message for an import its sender doesn't have");
          message.ack();
          return "dropped";
        }
        // Bad rows never get here: they are saved as failures. What is left is mostly temporary,
        // such as a database that is asleep, so wait a little longer before each new try. After
        // maxRetries (cloudflare.config.ts) Cloudflare moves the message to the dead-letter queue.
        logProblem("An import message failed", error, { attempt: message.attempts });
        message.retry({ delaySeconds: deadLetters ? 300 : 10 * 2 ** Math.min(message.attempts - 1, 5) });
        return "retry";
      }
    }, (outcome) => outcome);
  }
}

// --------------------------------------------------------------- the status

const REASONS_SHOWN = 10;
const RANGES_SHOWN = 15;

export const importStatusSchema = z.object({
  importId: z.string(),
  status: z.enum(["running", "finished", "refused"]),
  startedAt: z.string(),
  totalRows: z.number(),
  rowsDone: z.number(),
  rowsFailed: z.number(),
  rowsWaiting: z.number(),
  failures: z.array(z.object({ reason: z.string(), count: z.number(), rows: z.string() })).describe("Grouped by reason. Row 1 is the header."),
  moreReasons: z.number(),
});
export type ImportStatus = z.infer<typeof importStatusSchema>;

const STATUS_SQL = `
  SELECT i.import_id AS "importId", i.status, i.created_at AS "startedAt", i.total_rows AS total,
         (SELECT count(*)::int FROM orders o WHERE o.org_id = $1 AND o.import_id = i.import_id) AS done,
         (SELECT count(*)::int FROM import_failures f WHERE f.org_id = $1 AND f.import_id = i.import_id) AS failed
  FROM imports i WHERE i.org_id = $1 AND i.created_by = $2 AND ($3::uuid IS NULL OR i.import_id = $3::uuid)
  ORDER BY i.created_at DESC, i.import_id LIMIT 1`;
const REASONS_SQL = `
  SELECT reason, count(*)::int AS count, array_agg(import_row ORDER BY import_row) AS rows, count(*) OVER ()::int AS reasons
  FROM import_failures WHERE org_id = $1 AND import_id = $2 GROUP BY reason ORDER BY count(*) DESC, reason LIMIT $3`;

// Only the person's own imports. No importId means their latest. Null means there is none.
export async function readImport(db: Client, who: Who, importId?: string): Promise<ImportStatus | null> {
  const found = (await db.query<{ importId: string; status: string; startedAt: Date; total: number; done: number; failed: number }>(
    STATUS_SQL, [who.orgId, who.userId, importId ?? null])).rows[0];
  if (!found) return null;
  const { rows: reasons } = await db.query<{ reason: string; count: number; rows: number[]; reasons: number }>(
    REASONS_SQL, [who.orgId, found.importId, REASONS_SHOWN]);
  const waiting = found.total - found.done - found.failed;
  return {
    importId: found.importId,
    status: found.status === "refused" ? "refused" : waiting > 0 ? "running" : "finished",
    startedAt: found.startedAt.toISOString(),
    totalRows: found.total, rowsDone: found.done, rowsFailed: found.failed, rowsWaiting: waiting,
    failures: reasons.map(({ reason, count, rows }) => ({ reason, count, rows: asRanges(rows) })),
    moreReasons: Math.max(0, (reasons[0]?.reasons ?? 0) - reasons.length),
  };
}

// [2, 3, 4, 9] becomes "2-4, 9": a refused import can have hundreds of rows with one reason.
export function asRanges(rows: number[]): string {
  const ranges: [first: number, last: number][] = [];
  for (const row of rows) {
    const current = ranges.at(-1);
    if (current && row === current[1] + 1) current[1] = row;
    else ranges.push([row, row]);
  }
  const shown = ranges.slice(0, RANGES_SHOWN).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  return shown.join(", ") + (ranges.length > RANGES_SHOWN ? ", and more" : "");
}

