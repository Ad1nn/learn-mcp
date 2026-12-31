import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findRole, ROLES } from "./auth";
import { DATABASES, findTenantRow } from "./db";
import { currentRequestId } from "./observe";

// The tenant module: the ONE place that works out who is calling, for which company, with
// which role, and where that company's data lives. It runs once per request. Every tool gets
// the result (ctx), and none of them looks any of this up from what the model sends.

export const TIERS = ["shared", "enterprise"] as const;

export const tenantContextSchema = z.object({
  // The company (tenant) the person picked when they connected the app. It is signed into
  // the token, so one token speaks for one company for its whole life.
  orgId: z.string().regex(/^[A-Za-z0-9_-]+$/),
  userId: z.string().regex(/^[A-Za-z0-9_-]+$/),
  // Their role in that company right now, read on this request.
  role: z.enum(ROLES),
  tier: z.enum(TIERS),
  // Which database holds the company's data. Only src/db.ts uses this.
  database: z.enum(DATABASES),
});
export type TenantContext = z.infer<typeof tenantContextSchema>;

// The access token's payload, after Better Auth has checked its signature, issuer,
// audience and expiry.
type TokenClaims = Record<string, unknown>;

// Turns the token's checked claims into a TenantContext, or explains why it can't.
// - sub is the user's ID, set by our own auth server.
// - org_id is the company chosen at sign-in (customAccessTokenClaims in auth.ts).
// Membership and role are read again on EVERY request: someone removed from the company, or
// demoted, feels it on their next call, even though their token hasn't expired yet.
export async function resolveTenant(
  env: Env,
  claims: TokenClaims,
): Promise<{ ok: true; ctx: TenantContext } | { ok: false; message: string }> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id : "";
  if (!userId || !orgId) {
    return { ok: false, message: "This access token names no user or company. Disconnect and connect the app again." };
  }
  const role = await findRole(env, userId, orgId);
  if (!role) {
    return { ok: false, message: "You are no longer a member of the company this connection is for. Ask its admin, or connect again." };
  }
  // Only now, for a real member, do we ask where the company's data is.
  const { tier, database } = await findTenantRow(orgId);
  return { ok: true, ctx: tenantContextSchema.parse({ orgId, userId, role, tier, database }) };
}

// Null when the caller is an admin of the company at this moment, or else the refusal to
// return. Admin tools call this first, instead of trusting the role read a moment earlier.
export async function refuseUnlessAdmin(env: Env, ctx: TenantContext, action: string): Promise<ToolError | null> {
  const role = await findRole(env, ctx.userId, ctx.orgId);
  if (role === "admin") return null;
  return toolError(
    `Forbidden (403): only an admin of your company can ${action}. ` +
      `Your role is ${role ?? "not a member"}. Ask a company admin if you need this.`,
  );
}

export type ToolError = { isError: true; content: { type: "text"; text: string }[] };
export function toolError(text: string): ToolError {
  return { isError: true, content: [{ type: "text", text }] };
}

// ------------------------------------------------------------- tenant-scoped names

// A KV key that belongs to one company, such as org:abc123:settings. Never write a key by
// hand: two companies must not be able to meet in one entry. Each part is encoded, so a part
// that contains ":" can't pretend to be two parts.
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (!ctx.orgId || parts.length === 0) throw new Error("tenantKey needs a company and a name.");
  return ["org", ctx.orgId, ...parts].map(encodeURIComponent).join(":");
}

// The name of a person's Durable Object inside a company (used from step 11).
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(ctx, "user", ctx.userId);
}

// What every queue message, Workflow run, task and event will carry (used from step 12), so
// background work knows whom it acts for. It holds no role on purpose: by the time the work
// runs the role may have changed, so the handler must look it up again.
export const tenantEnvelopeSchema = z.strictObject({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function tenantEnvelope(
  // The ID of the request this is part of, so that its background work can be found again.
  ctx: Pick<TenantContext, "orgId" | "userId">, requestId: string = currentRequestId() ?? crypto.randomUUID(),
): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}

// The other end: background work turns its envelope back into a person, a company and that
// company's database. It gives no role. Whoever writes for this person must ask findRole
// (auth.ts) right before writing, because they may have been removed or demoted since.
export async function tenantFromEnvelope(envelope: TenantEnvelope): Promise<Pick<TenantContext, "orgId" | "userId" | "database">> {
  const { orgId, userId } = tenantEnvelopeSchema.parse(envelope);
  const { database } = await findTenantRow(orgId);
  return { orgId, userId, database };
}

// ------------------------------------------------- handing the context to the tools

// The MCP SDK passes AuthInfo through to the server factory untouched. We put the context in
// its "extra" field, and read it back (and check it) in buildServer.
export function toAuthInfo(resource: string, claims: TokenClaims, ctx: TenantContext): AuthInfo {
  return {
    // Left empty on purpose. The token was checked at the door, and nothing behind it needs it. What
    // the tools don't have, they can't pass on to another service, and it can't end up in a log.
    token: "",
    // For the 403 that names a missing permission: it tells the app where to ask for it.
    resource: new URL(resource),
    // azp ("authorized party") is the app the token was issued to, such as Claude.
    clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    extra: { tenant: ctx },
  };
}

export function tenantFromAuthInfo(authInfo: AuthInfo | undefined): TenantContext {
  // If this ever fails, the request skipped the auth check in index.ts: refuse loudly.
  // Frozen, so no tool can change the company halfway through.
  return Object.freeze(tenantContextSchema.parse(authInfo?.extra?.tenant));
}

// A JSON-RPC error over HTTP. 403: the token is valid, but this person may not use it here.
// 429: too many requests.
// 503: we couldn't find out where the company's data is, so we do nothing rather than guess.
export function refusal(status: 403 | 429 | 503, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: status === 403 ? -32003 : -32603, message }, id: null }), {
    status,
    headers: { "Content-Type": "application/json", ...(status === 429 && { "Retry-After": "60" }) },
  });
}
