import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, mcpResource } from "./auth";
import { registerCompanyTools } from "./company-tools";
import { errorCode } from "./db";
import { consumeEvents, sweepEvents } from "./event-delivery";
import { registerEvents } from "./event-protocol";
import { registerEventTools } from "./event-tools";
import { consentPage, invitationPage, selectCompanyPage, signInPage } from "./pages";
import { registerDraftTools } from "./draft-tools";
import { registerImportTools } from "./import-tools";
import { consumeImports } from "./imports";
import { registerReportTasks } from "./report-tasks";
import { registerReportTools } from "./report-tools";
import { registerSalesTools } from "./sales-tools";
import { registerSearchTools } from "./search-tools";
import { registerSkills } from "./skills";
import { registerWidgets } from "./widgets";
import { refusal, resolveTenant, tenantFromAuthInfo, toAuthInfo } from "./tenant";

// Cloudflare finds the Durable Object class among this file's exports (wrangler.jsonc names it).
export { UserState } from "./user-state";
// And the Workflow class.
export { GenerateSalesReport } from "./report-workflow";

// Builds a brand-new MCP server for ONE request, for ONE signed-in person in ONE company.
// Nothing lives in memory between requests: what must last is in Neon, D1, KV or the person's
// UserState object. The tenant was worked out in fetch() below before
// this runs; the tools only read it.
function buildServer(request: McpRequestContext): McpServer {
  const ctx = tenantFromAuthInfo(request.authInfo);
  const server = new McpServer({ name: "learn-mcp-step-15", version: "1.0.0" });

  registerSalesTools(server, ctx);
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
            console.error("Resolving the tenant failed:", errorCode(error));
            return null;
          });
          if (!result) return refusal(503, "The server could not look up your company just now. Try again in a few seconds.");
          if (!result.ok) return refusal(403, result.message);
          const token = req.headers.get("Authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
          return mcpHandler.fetch(req, { authInfo: toAuthInfo(token, claims, result.ctx) });
        },
        // Tokens must have been issued for this exact address.
        { resource: mcpResource(env) },
      );
      // No token or a bad one gets a 401 whose WWW-Authenticate header points to
      // /.well-known/oauth-protected-resource, which tells the app where to sign in.
      return protectedMcp(request);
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

  // And this once an hour (wrangler.jsonc).
  async scheduled() {
    await sweepEvents();
  },
} satisfies ExportedHandler<Env>;
