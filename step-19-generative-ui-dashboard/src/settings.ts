import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { logProblem } from "./observe";
import { tenantKey, type TenantContext } from "./tenant";

// Each company's own settings. The truth is in Neon, in the company's own database, behind
// row-level security. Workers KV holds a copy, because almost every tool call needs it.

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.number().min(0.01).max(9_999_999_999).nullable(),
});
export type Settings = z.infer<typeof settingsSchema>;

// What a company has until its admin changes something. Pakistan's fiscal year starts in July.
export const DEFAULTS: Settings = { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: null };

const READ_SQL = `
  SELECT currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"
  FROM company_settings WHERE org_id = $1`;
const SAVE_SQL = `
  INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (org_id) DO UPDATE SET currency = excluded.currency, sales_threshold = excluded.sales_threshold,
    fiscal_year_start_month = excluded.fiscal_year_start_month, updated_by = excluded.updated_by, updated_at = now()
  RETURNING currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"`;

// KV can serve an old copy for a minute or more in other parts of the world. That is fine for
// a currency label. It would not be fine for a role, so roles are never cached.
const CACHE_SECONDS = 300;
const cacheKey = (ctx: TenantContext) => tenantKey(ctx, "settings");

export async function getSettings(ctx: TenantContext): Promise<Settings> {
  // A broken or unexpected cache entry counts as no entry: the database has the truth.
  const cached = settingsSchema.safeParse(await env.SETTINGS_CACHE.get(cacheKey(ctx), "json").catch(() => null));
  if (cached.success) return cached.data;
  const { rows } = await forTenant(ctx, (db) => db.query<Settings>(READ_SQL, [ctx.orgId]));
  const settings = rows[0] ?? DEFAULTS;
  await env.SETTINGS_CACHE.put(cacheKey(ctx), JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }).catch(logCacheError);
  return settings;
}

// Changes only what is given. It starts from the database, not the cache, so an old copy can't
// undo someone's earlier change. The caller must have checked that this person is an admin.
export async function updateSettings(ctx: TenantContext, changes: Partial<Settings>): Promise<Settings> {
  const saved = await forTenant(ctx, async (db) => {
    // Two admins saving at once take turns, so neither change is lost.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('settings:' || $1, 0))", [ctx.orgId]);
    const before = (await db.query<Settings>(READ_SQL, [ctx.orgId])).rows[0] ?? DEFAULTS;
    const next: Settings = { ...before, ...changes };
    const { rows } = await db.query<Settings>(SAVE_SQL, [ctx.orgId, next.currency, next.fiscalYearStartMonth, next.salesThreshold, ctx.userId]);
    return rows[0]!;
  }, "write");
  // The change is saved. If clearing the copy fails, it expires by itself within 5 minutes.
  await env.SETTINGS_CACHE.delete(cacheKey(ctx)).catch(logCacheError);
  return saved;
}

function logCacheError(error: unknown): void {
  logProblem("Settings cache error", error);
}
