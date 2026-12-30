import { waitUntil } from "cloudflare:workers";
import { errorCode, forTenant } from "./db";
import type { TenantContext } from "./tenant";

// The audit log (table audit_log): who used which tool, when, and how it ended. Never what was
// in the call: no arguments, names, amounts or tokens.

export type AuditResult = "ok" | "asked" | "refused" | "failed";
type Entry = { actor: string; app: string; action: string; result: AuditResult; durationMs?: number };
export const BACKGROUND = "background";
type Where = Pick<TenantContext, "orgId" | "database">;

export async function saveAudit(where: Where, { actor, app, action, result, durationMs }: Entry): Promise<void> {
  try {
    await forTenant(where, (db) => db.query(
      "INSERT INTO audit_log (org_id, actor, app, action, result, duration_ms) VALUES ($1, $2, $3, $4, $5, $6)",
      [where.orgId, actor, app.slice(0, 500), action, result, durationMs ?? null]), "write");
  } catch (error) {
    // The action itself is over, so it can't be undone for this. Cloudflare's log keeps the line instead.
    console.error("AUDIT not saved:", JSON.stringify({ orgId: where.orgId, actor, action, result }), errorCode(error));
  }
}

// After the answer was sent, so that the log slows no one down.
export function auditLater(where: Where, entry: Entry): void {
  waitUntil(saveAudit(where, entry));
}
