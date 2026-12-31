import type { Client } from "pg";
import { z } from "zod";
import { confirmation } from "./confirm";
import { forTenant } from "./db";
import type { TenantContext } from "./tenant";

// Each company's playbook settings. The truth is in Neon, behind row-level security, and
// src/skills.ts turns it into the company-playbook skill. There is no copy in KV: an old copy
// would give the skill an old fingerprint, and an app could go on using text the admin changed.

// One line of plain text. Refused: line breaks and other control characters, which could make
// the text look like a new part of the skill, and characters that hide text or reverse its order.
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/u;
export const line = (max: number) =>
  z.string().trim().min(1).max(max).refine((text) => !HIDDEN.test(text), { message: "Use one line of plain text, with no line breaks or hidden characters." });

export const playbookSchema = z.object({
  monthlySalesTarget: z.number().min(0.01).max(9_999_999_999).nullable(),
  productTerms: z.array(z.strictObject({ product: line(100), terms: line(300) })).max(20),
  signOffSteps: z.array(line(200)).max(10),
});
export type Playbook = z.infer<typeof playbookSchema>;

const { monthlySalesTarget, productTerms, signOffSteps } = playbookSchema.shape;
export const playbookChangesSchema = z
  .strictObject({
    monthlySalesTarget: monthlySalesTarget.optional().describe("Sales the company aims for each month, in its own currency. null removes it."),
    productTerms: productTerms.optional().describe("Up to 20 products or product groups, each with its terms in one line. Replaces the whole list; [] empties it."),
    signOffSteps: signOffSteps.optional().describe("Up to 10 steps, in order, one line each: who approves what. Replaces the whole list; [] empties it."),
    confirmation,
  })
  .refine(({ confirmation: _, ...changes }) => Object.values(changes).some((v) => v !== undefined), { message: "Give at least one part to change." });
export type PlaybookChanges = Omit<z.infer<typeof playbookChangesSchema>, "confirmation">;

const NOTHING: Playbook = { monthlySalesTarget: null, productTerms: [], signOffSteps: [] };
export const isEmpty = (p: Playbook) => p.monthlySalesTarget === null && p.productTerms.length === 0 && p.signOffSteps.length === 0;

const COLUMNS = `monthly_sales_target::float8 AS "monthlySalesTarget", product_terms AS "productTerms", sign_off_steps AS "signOffSteps"`;

export async function readPlaybook(db: Client, orgId: string): Promise<Playbook> {
  const { rows } = await db.query(`SELECT ${COLUMNS} FROM company_playbooks WHERE org_id = $1`, [orgId]);
  // Checked again on the way out: jsonb can hold any shape. This also puts the keys in one fixed
  // order, so the same playbook always gives the same skill text, and so the same fingerprint.
  return rows[0] ? playbookSchema.parse(rows[0]) : NOTHING;
}

export async function savePlaybook(
  db: Client, who: Pick<TenantContext, "orgId" | "userId">, changes: PlaybookChanges,
): Promise<{ playbook: Playbook; previous: Playbook }> {
  // Two admins saving at once take turns, so neither change is lost.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('playbook:' || $1, 0))", [who.orgId]);
  const previous = await readPlaybook(db, who.orgId);
  const next: Playbook = { ...previous, ...changes };
  await db.query(
    `INSERT INTO company_playbooks (org_id, monthly_sales_target, product_terms, sign_off_steps, updated_by)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
     ON CONFLICT (org_id) DO UPDATE SET monthly_sales_target = excluded.monthly_sales_target, product_terms = excluded.product_terms,
       sign_off_steps = excluded.sign_off_steps, updated_by = excluded.updated_by, updated_at = now()`,
    [who.orgId, next.monthlySalesTarget, JSON.stringify(next.productTerms), JSON.stringify(next.signOffSteps), who.userId],
  );
  return { playbook: await readPlaybook(db, who.orgId), previous };
}

export const getPlaybook = (ctx: TenantContext) => forTenant(ctx, (db) => readPlaybook(db, ctx.orgId));

// The caller must have checked that this person is an admin.
export const changePlaybook = (ctx: TenantContext, changes: PlaybookChanges) => forTenant(ctx, (db) => savePlaybook(db, ctx, changes), "write");
