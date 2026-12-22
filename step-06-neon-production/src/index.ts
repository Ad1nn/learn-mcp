import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { createAuth, findRole, mcpResource } from "./auth";
import { forbidden, identityFromAuthInfo, resolveIdentity, toAuthInfo, type Identity } from "./identity";
import { consentPage, selectCompanyPage, signInPage } from "./pages";
import { registerSalesTools } from "./sales-tools";

// Builds a brand-new MCP server for ONE request, for ONE signed-in person. Nothing lives
// in memory between requests. The identity was checked in fetch() below before this runs;
// the tools only read it.
// The sales data is in Neon Postgres (step 5), reached through Hyperdrive (step 6).
function buildServer(ctx: McpRequestContext): McpServer {
  const identity = identityFromAuthInfo(ctx.authInfo);
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });

  registerSalesTools(server, identity);
  registerCompanyMembersTool(server, identity);

  return server;
}

// ADMIN ONLY: who is in my company? Every member can SEE this tool in the list, but
// the handler checks the caller's role on every call: hiding a tool is not a permission check.
function registerCompanyMembersTool(server: McpServer, identity: Identity): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company, with each person's name, email and role (member or admin). " +
        "Only company admins may use this; for anyone else it returns a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({ name: z.string(), email: z.string(), role: z.string(), joinedAt: z.string() }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // Look the role up again right now, rather than trusting what we read earlier.
      const role = await findRole(env, identity.userId, identity.orgId);
      if (role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text:
                "Forbidden (403): only an admin of your company can list its members. " +
                "Your role is " + (role ?? "not a member") + ". Ask a company admin if you need this list.",
            },
          ],
        };
      }
      const { results } = await env.AUTH_DB.prepare(
        `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
           FROM member m JOIN user u ON u.id = m.userId
          WHERE m.organizationId = ?1
          ORDER BY m.createdAt`,
      )
        .bind(identity.orgId)
        .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
      // D1 may return dates as numbers or strings: show them all the same way.
      const members = results.map((m) => ({ ...m, joinedAt: new Date(m.joinedAt).toISOString() }));
      const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      return {
        content: [{ type: "text", text: `${members.length} member(s) in your company:\n${lines.join("\n")}` }],
        structuredContent: { members },
      };
    },
  );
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
          const result = await resolveIdentity(env, claims);
          if (!result.ok) return forbidden(result.message);
          const token = req.headers.get("Authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
          return mcpHandler.fetch(req, { authInfo: toAuthInfo(token, claims, result.identity) });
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

    // 3. The pages a person sees while connecting the app.
    if (request.method === "GET") {
      if (url.pathname === "/sign-in") return signInPage();
      if (url.pathname === "/select-company") return selectCompanyPage();
      if (url.pathname === "/consent") return consentPage(request, auth);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
