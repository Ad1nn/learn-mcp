import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findRole, ROLES } from "./auth";

// Who is calling, as far as the tools are concerned. Built once per request from the
// VERIFIED access token, never from anything the model sends in a tool's arguments.
export const identitySchema = z.object({
  userId: z.string().min(1),
  // The company (tenant) the person picked when they connected the app.
  orgId: z.string().min(1),
  // Their role in that company right now, read from D1 on this request.
  role: z.enum(ROLES),
});
export type Identity = z.infer<typeof identitySchema>;

// The access token's payload, after Better Auth has checked its signature, issuer,
// audience and expiry.
type TokenClaims = Record<string, unknown>;

// Turns the token's checked claims into an Identity, or explains why it can't.
// - sub is the user's ID, set by our own auth server.
// - org_id is the company chosen at sign-in (customAccessTokenClaims in auth.ts).
// The membership is checked again in D1 on EVERY request: someone removed from the
// company loses access on their next call, even though their token hasn't expired yet.
export async function resolveIdentity(
  env: Env,
  claims: TokenClaims,
): Promise<{ ok: true; identity: Identity } | { ok: false; message: string }> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id : "";
  if (!userId || !orgId) {
    return { ok: false, message: "This access token names no user or company. Disconnect and connect the app again." };
  }
  const role = await findRole(env, userId, orgId);
  if (!role) {
    return { ok: false, message: "You are no longer a member of the company this connection is for. Ask its admin, or connect again." };
  }
  return { ok: true, identity: { userId, orgId, role } };
}

// The MCP SDK passes AuthInfo through to the server factory untouched. We put the
// identity in its "extra" field, and read it back (and check it) in buildServer.
export function toAuthInfo(token: string, claims: TokenClaims, identity: Identity): AuthInfo {
  return {
    token,
    // azp ("authorized party") is the app the token was issued to, such as Claude.
    clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    extra: { identity },
  };
}

export function identityFromAuthInfo(authInfo: AuthInfo | undefined): Identity {
  // If this ever fails, the request skipped the auth check in index.ts: refuse loudly.
  return identitySchema.parse(authInfo?.extra?.identity);
}

// A JSON-RPC error with HTTP 403: the token is valid, but this person may not use it here.
export function forbidden(message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32003, message }, id: null }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  });
}
