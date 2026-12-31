import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// Every 2026-07-28 request describes itself: no initialize handshake and no session header.
// The version and client details travel in the body's _meta, and Mcp-Method/Mcp-Name repeat
// the method and its name (a tool or prompt name, or a resource URI) as headers, so gateways
// can route without reading the body.
// From step 4 every call carries the signed-in user's access token (pass null to send none).
let nextId = 1;
export async function rawRpc(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  // What the app says it can do. Step 14's tests pass TASKS here; the others say nothing.
  capabilities: Record<string, unknown> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    // A direct call into the Worker has no Host header, and the handler refuses requests without one.
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (name !== undefined) headers["Mcp-Name"] = name;
  if (token !== null) headers["Authorization"] = `Bearer ${token}`;
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": capabilities,
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

export async function rpc(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  capabilities?: Record<string, unknown>,
): Promise<RpcBody> {
  const response = await rawRpc(token, method, params, name, capabilities);
  return (await response.json()) as RpcBody;
}

// Like an app without forms, whose user always says yes: when a tool asks first, it sends the
// confirmation token back.
export async function callTool(token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const answer = await callOnce(token, name, args);
  const confirmation = tokenOf(answer);
  return confirmation ? callOnce(token, name, { ...args, confirmation }) : answer;
}

export const tokenOf = (answer: ToolResult): string | undefined =>
  (answer.structuredContent?.confirmation as { token: string } | undefined)?.token;

// One call, and the answer as it is.
export async function callOnce(token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const body = await rpc(token, "tools/call", { name, arguments: args }, name);
  expect(body.error).toBeUndefined();
  return body.result as ToolResult;
}

export type RpcBody = { result?: unknown; error?: { code: number; message: string; data?: unknown } };
export type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};
