import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// Every 2026-07-28 request describes itself: no initialize handshake and no session header.
// The version and client details travel in the body's _meta, and Mcp-Method/Mcp-Name repeat
// the method and its name (a tool or prompt name, or a resource URI) as headers, so gateways
// can route without reading the body.
let nextId = 1;
export async function rpc(method: string, params: Record<string, unknown> = {}, name?: string): Promise<RpcBody> {
  const headers: Record<string, string> = {
    // A direct call into the Worker has no Host header, and the handler refuses requests without one.
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (name !== undefined) headers["Mcp-Name"] = name;
  const response = await exports.default.fetch("http://localhost/mcp", {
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
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
  return (await response.json()) as RpcBody;
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const body = await rpc("tools/call", { name, arguments: args }, name);
  expect(body.error).toBeUndefined();
  return body.result as ToolResult;
}

export type RpcBody = { result?: unknown; error?: { code: number; message: string } };
export type Note = { id: string; account: string; kind: string; text: string; createdAt: string };
export type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};
