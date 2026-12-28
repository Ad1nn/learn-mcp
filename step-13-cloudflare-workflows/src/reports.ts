import type { Client } from "pg";
import { z } from "zod";
import type { TenantContext } from "./tenant";

// The SQL of the yearly sales reports. The Workflow (report-workflow.ts) builds them one step at
// a time, and the tools (report-tools.ts) start, show and approve them.
//
// Workflows runs a failed step again, also when only its answer was lost. So every function that
// a step calls gives the same result when it runs twice.

type Who = Pick<TenantContext, "orgId" | "userId">;

export const REPORT_STATUSES = ["running", "waiting_for_approval", "published", "refused", "expired", "failed"] as const;
const ACTIVE = `status IN ('running', 'waiting_for_approval')`;

const numbersSchema = z.object({ orders: z.number(), units: z.number(), revenue: z.number() });
const namedSchema = numbersSchema.extend({ name: z.string() });
export const salesReportSchema = z.object({
  total: numbersSchema,
  months: z.array(numbersSchema.extend({ month: z.string() })),
  topProducts: z.array(namedSchema),
  productsSold: z.number(),
  topCustomers: z.array(namedSchema),
  customersWithOrders: z.number(),
});
export type SalesReport = z.infer<typeof salesReportSchema>;

// The envelope names a report that this person didn't start in this company. No retry helps.
export class UnknownReport extends Error {}

// --------------------------------------------------------------------- starting

export type StartedReport = { runId: string; isNew: boolean };

// Records a new report, or finds the person's own one for that year that is still going on. The
// model may repeat a call whose answer was lost, and that must not build everything twice.
export async function startReport(db: Client, who: Who, year: number, currency: string, newId: string): Promise<StartedReport> {
  // Two calls at the same moment: the second waits, then finds the first's report.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('report:' || $1 || ':' || $2 || ':' || $3::text, 0))", [who.orgId, who.userId, year]);
  const { rows } = await db.query<{ runId: string }>(
    `SELECT run_id AS "runId" FROM sales_reports WHERE org_id = $1 AND started_by = $2 AND year = $3 AND ${ACTIVE}`, [who.orgId, who.userId, year]);
  if (rows[0]) return { runId: rows[0].runId, isNew: false };
  await db.query("INSERT INTO sales_reports (org_id, run_id, year, currency, started_by) VALUES ($1, $2, $3, $4, $5)",
    [who.orgId, newId, year, currency, who.userId]);
  return { runId: newId, isNew: true };
}

// ------------------------------------------------------- step 1: open the report

export type OpenReport = { year: number; lastOrderId: number };

// Decides which orders count: the ones that exist now. On a second run the first answer stays
// (coalesce), so all pages agree on where the report ends.
export async function openReport(db: Client, who: Who, runId: string): Promise<OpenReport> {
  const { rows } = await db.query<OpenReport>(
    `UPDATE sales_reports SET step = 'Reading orders, page 1',
       last_order_id = coalesce(last_order_id, (SELECT max(order_id) FROM orders WHERE org_id = $1), 0)
     WHERE org_id = $1 AND run_id = $2 AND started_by = $3 AND status = 'running'
     RETURNING year, last_order_id AS "lastOrderId"`, [who.orgId, runId, who.userId]);
  if (!rows[0]) throw new UnknownReport();
  return rows[0];
}

// ------------------------------------------------------ step 2: read a page of orders

export const ORDERS_PER_PAGE = 500;

// Money is counted in cents (whole numbers), so adding up pages can't leave a stray 0.0000001.
type Sums = { orders: number; units: number; cents: number };
type PageSums = Sums & { by: "all" | "month" | "product" | "customer"; key: string };
export type Page = { nextAfter: number | null; sums: PageSums[] };

// $4 is the last order of the page before. GROUPING SETS adds up one page in four ways at once,
// so the raw orders never leave the database: a step may save at most 1 MB.
const PAGE_SQL = `
  WITH page AS (
    SELECT order_id, order_date, customer_id FROM orders
    WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($2 + 1, 1, 1)
      AND order_id > $4 AND order_id <= $3
    ORDER BY order_id LIMIT $5
  ), lines AS (
    SELECT p.order_id, to_char(p.order_date, 'YYYY-MM') AS month, p.customer_id, i.product_id, i.quantity, i.quantity * i.unit_price AS amount
    FROM page p JOIN order_items i ON i.org_id = $1 AND i.order_id = p.order_id
  )
  SELECT CASE WHEN grouping(month) = 0 THEN 'month' WHEN grouping(product_id) = 0 THEN 'product'
              WHEN grouping(customer_id) = 0 THEN 'customer' ELSE 'all' END AS by,
         coalesce(month, product_id::text, customer_id::text, '') AS key,
         count(DISTINCT order_id)::int AS orders, coalesce(sum(quantity), 0)::int AS units,
         coalesce(sum(amount) * 100, 0)::float8 AS cents,
         (SELECT count(*)::int FROM page) AS "pageOrders", (SELECT max(order_id) FROM page) AS "lastRead"
  FROM lines GROUP BY GROUPING SETS ((month), (product_id), (customer_id), ())
  ORDER BY 1, 2`;

export async function readPage(
  db: Client, who: Who, runId: string, { year, lastOrderId }: OpenReport, after: number, page: number, size = ORDERS_PER_PAGE,
): Promise<Page> {
  const { rows } = await db.query<PageSums & { pageOrders: number; lastRead: number | null }>(PAGE_SQL, [who.orgId, year, lastOrderId, after, size]);
  const { pageOrders, lastRead } = rows[0]!; // The "all" group is always there.
  const nextAfter = pageOrders === size ? lastRead : null;
  // Saved together with the end of this step, so it names the step that comes next.
  await setStep(db, who, runId, nextAfter === null ? "Adding up the totals" : `Reading orders, page ${page + 1}`);
  return { nextAfter, sums: rows.map(({ by, key, orders, units, cents }) => ({ by, key, orders, units, cents })) };
}

async function setStep(db: Client, who: Who, runId: string, step: string): Promise<void> {
  await db.query("UPDATE sales_reports SET step = $4 WHERE org_id = $1 AND run_id = $2 AND started_by = $3 AND status = 'running'", [who.orgId, runId, who.userId, step]);
}

// ------------------------------------------------- step 3: add up and save the report

const TOP = 10;

// Adds the pages together. An order is on one page only, so orders can simply be added.
export function addUp(pages: Page[], by: PageSums["by"]): (Sums & { key: string })[] {
  const all = new Map<string, Sums & { key: string }>();
  for (const { key, orders, units, cents } of pages.flatMap((p) => p.sums).filter((s) => s.by === by)) {
    const sum = all.get(key) ?? { key, orders: 0, units: 0, cents: 0 };
    all.set(key, { key, orders: sum.orders + orders, units: sum.units + units, cents: sum.cents + cents });
  }
  return [...all.values()];
}

const inMoney = ({ orders, units, cents }: Sums) => ({ orders, units, revenue: cents / 100 });

export async function saveReport(db: Client, who: Who, runId: string, pages: Page[]): Promise<void> {
  const biggest = (by: "product" | "customer") => addUp(pages, by).sort((a, b) => b.cents - a.cents || Number(a.key) - Number(b.key));
  const products = biggest("product");
  const customers = biggest("customer");
  const named = async (sql: string, sums: (Sums & { key: string })[]) => {
    const top = sums.slice(0, TOP);
    const { rows } = await db.query<{ id: number; name: string }>(sql, [who.orgId, top.map((s) => Number(s.key))]);
    const names = new Map(rows.map((r) => [String(r.id), r.name]));
    return top.map((s) => ({ name: names.get(s.key) ?? "Unknown", ...inMoney(s) }));
  };
  const report: SalesReport = {
    total: inMoney(addUp(pages, "all")[0] ?? { orders: 0, units: 0, cents: 0 }),
    months: addUp(pages, "month").sort((a, b) => a.key.localeCompare(b.key)).map((s) => ({ month: s.key, ...inMoney(s) })),
    topProducts: await named("SELECT product_id AS id, name FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])", products),
    productsSold: products.length,
    topCustomers: await named("SELECT customer_id AS id, name FROM customers WHERE org_id = $1 AND customer_id = ANY($2::int[])", customers),
    customersWithOrders: customers.length,
  };
  // The row exists already, so saving twice writes the same values over themselves. A run that
  // has moved on (approved, say) is left alone.
  await db.query(
    `UPDATE sales_reports SET report = $4, status = 'waiting_for_approval', step = 'Waiting for approval'
     WHERE org_id = $1 AND run_id = $2 AND started_by = $3 AND ${ACTIVE}`, [who.orgId, runId, who.userId, JSON.stringify(report)]);
}

// ----------------------------------------------------------- step 5: publish, or end

// whyNotAllowed asks whether the approver and the starter STILL have the right, and is called
// just before publishing: days may lie between the start, the approval and this moment.
export async function publishReport(
  db: Client, who: Who, runId: string, approverId: string, whyNotAllowed: () => Promise<string | null>,
): Promise<"published" | "refused"> {
  const { rows } = await db.query<{ status: string }>(
    "SELECT status FROM sales_reports WHERE org_id = $1 AND run_id = $2 AND started_by = $3 FOR UPDATE", [who.orgId, runId, who.userId]);
  const status = rows[0]?.status;
  // This step ran before and only its answer was lost.
  if (status === "published" || status === "refused") return status;
  if (status !== "waiting_for_approval") throw new UnknownReport();
  const reason = await whyNotAllowed();
  if (reason) {
    await endReport(db, who, runId, "refused", reason);
    return "refused";
  }
  await db.query(
    `UPDATE sales_reports SET status = 'published', step = 'Published', approved_by = $3, published_at = now()
     WHERE org_id = $1 AND run_id = $2`, [who.orgId, runId, approverId]);
  return "published";
}

// Ends a report that will not be published. One that has ended already keeps its first reason. Like
// every write here it names the starter too, so a run can only ever touch its own report.
export async function endReport(db: Client, who: Who, runId: string, status: "refused" | "expired" | "failed", reason: string): Promise<void> {
  await db.query(`UPDATE sales_reports SET status = $4, reason = $5 WHERE org_id = $1 AND run_id = $2 AND started_by = $3 AND ${ACTIVE}`,
    [who.orgId, runId, who.userId, status, reason]);
}

// ------------------------------------------------------------------- showing it

export const reportStatusSchema = z.object({
  runId: z.string(),
  year: z.number(),
  status: z.enum(REPORT_STATUSES),
  step: z.string().describe("What the run is doing now, or was doing when it ended"),
  reason: z.string().nullable(),
  startedByYou: z.boolean(),
  startedAt: z.string(),
  publishedAt: z.string().nullable(),
  currency: z.string(),
  report: salesReportSchema.nullable(),
});
export type ReportStatus = z.infer<typeof reportStatusSchema>;

// $2 is the person and $3 whether they are an admin. Members see their own reports and published
// ones. Admins see all of the company's, because they must read a report before approving it.
const MAY_SEE = `org_id = $1 AND (started_by = $2 OR status = 'published' OR $3::boolean)`;

type Viewer = Pick<TenantContext, "orgId" | "userId" | "role">;

// No runId means the newest one they may see, their own first. Null means there is none.
export async function readReport(db: Client, who: Viewer, runId?: string): Promise<ReportStatus | null> {
  const { rows } = await db.query<Omit<ReportStatus, "startedAt" | "publishedAt"> & { startedAt: Date; publishedAt: Date | null }>(
    `SELECT run_id AS "runId", year, status, step, reason, started_by = $2 AS "startedByYou", created_at AS "startedAt",
            published_at AS "publishedAt", currency, report
     FROM sales_reports WHERE ${MAY_SEE} AND ($4::uuid IS NULL OR run_id = $4::uuid)
     ORDER BY started_by = $2 DESC, created_at DESC, run_id LIMIT 1`, [who.orgId, who.userId, who.role === "admin", runId ?? null]);
  const found = rows[0];
  return found ? { ...found, startedAt: found.startedAt.toISOString(), publishedAt: found.publishedAt?.toISOString() ?? null } : null;
}

export type WaitingReport = { runId: string; year: number; startedByYou: boolean };

// What an admin can approve now, oldest first. Members get an empty list.
export async function listWaiting(db: Client, who: Viewer): Promise<WaitingReport[]> {
  if (who.role !== "admin") return [];
  const { rows } = await db.query<WaitingReport>(
    `SELECT run_id AS "runId", year, started_by = $2 AS "startedByYou" FROM sales_reports
     WHERE org_id = $1 AND status = 'waiting_for_approval' ORDER BY created_at, run_id LIMIT 10`, [who.orgId, who.userId]);
  return rows;
}
