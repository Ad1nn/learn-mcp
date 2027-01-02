import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createInsufficientScopeError } from "better-auth/oauth2";
import { createAuth, mcpResource } from "./auth";
import { registerCompanyTools } from "./company-tools";
import { consumeEvents, sweepEvents } from "./event-delivery";
import { registerEvents } from "./event-protocol";
import { registerEventTools } from "./event-tools";
import { guardTools } from "./guard";
import { consentPage, invitationPage, selectCompanyPage, signInPage } from "./pages";
import { registerDashboardTool } from "./dashboard-tool";
import { registerDraftTools } from "./draft-tools";
import { registerImportTools } from "./import-tools";
import { consumeImports } from "./imports";
import { log, logProblem, withRequest } from "./observe";
import { registerReportTasks } from "./report-tasks";
import { registerReportTools } from "./report-tools";
import { registerSalesTools } from "./sales-tools";
import { APP_SCOPES, METHOD_SCOPES, READ } from "./scopes";
import { registerSearchTools } from "./search-tools";
import { registerSkills } from "./skills";
import { registerWidgets } from "./widgets";
import { refusal, resolveTenant, tenantFromAuthInfo, tenantObjectName, toAuthInfo } from "./tenant";

// Cloudflare finds the Durable Object class among this file's exports (cloudflare.config.ts names it).
export { UserState } from "./user-state";
// And the Workflow class.
export { GenerateSalesReport } from "./report-workflow";

// Builds a brand-new MCP server for ONE request, for ONE signed-in person in ONE company.
// Nothing lives in memory between requests: what must last is in Neon, D1, KV or the person's
// UserState object. The tenant was worked out in fetch() below before
// this runs; the tools only read it.
function buildServer(request: McpRequestContext): McpServer {
  const ctx = tenantFromAuthInfo(request.authInfo);
  const server = new McpServer({ name: "learn-mcp-step-19", version: "1.0.0" });

  // First, so that it covers every tool below: permission, clean answers and the audit log.
  guardTools(server, ctx, request.authInfo?.clientId ?? "unknown");
  registerSalesTools(server, ctx);
  registerDashboardTool(server, ctx);
  registerDraftTools(server, ctx);
  registerImportTools(server, ctx);
  registerReportTasks(server, ctx);
  registerReportTools(server, ctx);
  registerCompanyTools(server, ctx);
  registerSearchTools(server, ctx);
  registerEvents(server, ctx);
  registerEventTools(server, ctx);
  registerWidgets(server);
  registerSkills(server, ctx);

  return server;
}

// Created once when the Worker starts. It holds no request data:
// it just calls buildServer() for every request that reaches /mcp.
const mcpHandler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Built per request from env. Cheap, and it keeps nothing in memory.
    const auth = createAuth(env);

    // 1. The MCP endpoint: every call needs a valid access token made for THIS server.
    if (url.pathname === "/mcp" && request.method !== "OPTIONS") {
      const protectedMcp = requireMcpAuth(
        auth,
        async (req, claims) => {
          // The token is genuine (signature, issuer, expiry) and its audience is this
          // server's /mcp. Now: who is it, which company, and are they still a member?
          const result = await resolveTenant(env, claims).catch((error: unknown) => {
            logProblem("Resolving the tenant failed", error);
            return null;
          });
          if (!result) return refusal(503, "The server could not look up your company just now. Try again in a few seconds.");
          if (!result.ok) {
            log("request_refused", { status: 403, reason: "no longer a member" });
            return refusal(403, result.message);
          }
          // 300 requests a minute per person, of any kind. Cloudflare counts per location and not
          // exactly, which is fine against a flood. Writes have an exact limit (user-state.ts).
          const { success } = await env.REQUEST_LIMIT.limit({ key: tenantObjectName(result.ctx) });
          if (!success) {
            log("request_refused", { status: 429, reason: "too many requests", orgId: result.ctx.orgId, userId: result.ctx.userId });
            return refusal(429, "Too many requests. Wait a minute, then try again.");
          }
          const authInfo = toAuthInfo(mcpResource(env), claims, result.ctx);
          // Tools check their own permission (guard.ts). These methods aren't tools.
          const scope = METHOD_SCOPES[req.headers.get("Mcp-Method") ?? ""];
          if (scope && !authInfo.scopes.includes(scope)) throw createInsufficientScopeError([scope]);
          return mcpHandler.fetch(req, { authInfo });
        },
        // Tokens must have been issued for this exact address.
        // Every request needs the permission to read. The 401 names all three, because not every app
        // comes back for more later; the person can leave out two of them on the consent page.
        { resource: mcpResource(env), requiredScopes: [READ], challengeScopes: APP_SCOPES },
      );
      // No token or a bad one gets a 401 whose WWW-Authenticate header points to
      // /.well-known/oauth-protected-resource, which tells the app where to sign in.
      return withRequest(crypto.randomUUID(), () => protectedMcp(request));
    }
    if (url.pathname === "/mcp") return mcpHandler.fetch(request); // CORS preflight only

    // 2. Better Auth: sign-in, the OAuth endpoints and the discovery documents.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    // 3. The pages a person sees while connecting the app, or joining a company.
    if (request.method === "GET") {
      if (url.pathname === "/sign-in") return signInPage();
      if (url.pathname === "/select-company") return selectCompanyPage();
      if (url.pathname === "/invitation") return invitationPage();
      if (url.pathname === "/consent") return consentPage(request, auth);
    }
    return new Response("Not found", { status: 404 });
  },

  // Cloudflare calls this, not a user, when messages are waiting on one of our queues: orders to
  // import, events to send, and the dead-letter queue of each.
  async queue(batch) {
    if (/-events(-dlq)?$/.test(batch.queue)) await consumeEvents(batch);
    else await consumeImports(batch);
  },

  // And this once an hour (cloudflare.config.ts).
  async scheduled() {
    await sweepEvents();
  },
} satisfies ExportedHandler<Env>;
