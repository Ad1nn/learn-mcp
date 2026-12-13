import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every 2026-07-28 request describes itself: no initialize handshake and no session header.
// The version and client details travel in the body's _meta, and Mcp-Method/Mcp-Name repeat
// the method and tool name as headers so gateways can route without reading the body.
function callGreet(id: number, name: string): Promise<Response> {
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A direct call into the Worker has no Host header, and the handler refuses requests without one.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

type GreetReply = { id: number; result: { structuredContent: { greeting: string } } };

describe("stateless server", () => {
  it("keeps 20 concurrent greet calls apart", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i + 1}`);

    // Fire all 20 at once, so any state shared between requests would show up as mixed replies.
    const responses = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    for (const [i, response] of responses.entries()) {
      expect(response.status).toBe(200);
      const body = (await response.json()) as GreetReply;
      expect(body.id).toBe(i + 1);
      expect(body.result.structuredContent.greeting).toBe(
        `Hello, ${names[i]}! Welcome to Stockroom's MCP server.`,
      );
    }
  });
});
