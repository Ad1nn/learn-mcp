import { isInputRequiredResult, requireScopes, type McpServer } from "@modelcontextprotocol/server";
import { auditLater, type AuditResult } from "./audit";
import { TOOL_SCOPES } from "./scopes";
import type { TenantContext } from "./tenant";
import { cleanAnswer } from "./untrusted";

// What must hold for EVERY tool, in one place, so that a new tool can't forget it:
// 1. The app needs the tool's permission. The SDK checks it before the tool runs, and answers 403
//    with the name of the missing permission.
// 2. Hidden characters are taken out of the answer.
// 3. The call is written to the audit log.
// buildServer calls this before it registers any tool.
export function guardTools(server: McpServer, ctx: TenantContext, app: string): void {
  // registerTool has several typed forms. This wrapper passes everything on unchanged, so it works
  // on the plain function behind them.
  type Handler = (args: unknown, request: unknown) => unknown;
  type Register = (name: string, config: Record<string, unknown>, handler: Handler) => unknown;
  const register = server.registerTool.bind(server) as unknown as Register;

  const guarded: Register = (name, config, handler) => {
    const scope = TOOL_SCOPES[name];
    if (!scope) throw new Error(`Tool ${name} has no permission in src/scopes.ts`);
    return register(name, { ...config, scopeChallenge: requireScopes(scope) }, async (args, request) => {
      const started = Date.now();
      let result: AuditResult = "failed";
      try {
        const answer = await handler(args, request);
        result = resultOf(answer);
        return cleanAnswer(answer);
      } finally {
        auditLater(ctx, { actor: ctx.userId, app, action: name, result, durationMs: Date.now() - started });
      }
    });
  };
  server.registerTool = guarded as unknown as McpServer["registerTool"];
}

function resultOf(answer: unknown): AuditResult {
  if (isInputRequiredResult(answer)) return "asked";
  const { isError, structuredContent } = answer as { isError?: boolean; structuredContent?: { confirmation?: unknown } };
  if (!isError) return "ok";
  return structuredContent?.confirmation ? "asked" : "refused";
}
