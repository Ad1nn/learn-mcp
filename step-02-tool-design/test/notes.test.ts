import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every 2026-07-28 request describes itself: no initialize handshake and no session header.
// The version and client details travel in the body's _meta, and Mcp-Method/Mcp-Name repeat
// the method and tool name as headers so gateways can route without reading the body.
let nextId = 1;
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A direct call into the Worker has no Host header, and the handler refuses requests without one.
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result: ToolResult };
  return body.result;
}

type Note = { id: string; account: string; kind: string; text: string; createdAt: string };
type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool("create_note", {
      account: "Karachi Foods",
      kind: "call",
      text: "Called Ali, wants a price list on Friday.",
    });
    expect(created.isError).toBeFalsy();
    const note = created.structuredContent as Note;
    expect(note.account).toBe("Karachi Foods");

    const read = await callTool("get_note", { id: note.id });
    expect((read.structuredContent as Note).text).toBe("Called Ali, wants a price list on Friday.");

    const listed = await callTool("list_notes", {});
    const ids = (listed.structuredContent as { notes: { id: string }[] }).notes.map((n) => n.id);
    expect(ids).toContain(note.id);

    const deleted = await callTool("delete_note", { id: note.id });
    expect(deleted.structuredContent).toEqual({ deleted: true, id: note.id });

    // Gone now, and the error tells the model what to do next.
    const missing = await callTool("get_note", { id: note.id });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain("list_notes");
  });

  it("rejects a kind outside the enum with a clear error instead of saving it", async () => {
    const result = await callTool("create_note", { account: "Karachi Foods", kind: "phone", text: "Hi" });
    expect(result.isError).toBe(true);
  });

  it("rejects an ID that is not a UUID", async () => {
    const result = await callTool("get_note", { id: "note-1" });
    expect(result.isError).toBe(true);
  });

  it("pages through notes with a cursor", async () => {
    for (let i = 0; i < 3; i++) {
      await callTool("create_note", { account: `Account ${i}`, kind: "email", text: `Email ${i}` });
    }
    const first = (await callTool("list_notes", { limit: 2 })).structuredContent as {
      notes: unknown[];
      nextCursor: string | null;
    };
    expect(first.notes).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = (await callTool("list_notes", { limit: 2, cursor: first.nextCursor })).structuredContent as {
      notes: unknown[];
    };
    expect(second.notes.length).toBeGreaterThan(0);
  });

  it("keeps 20 concurrent create_note calls apart (nothing shared in memory)", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);
    const results = await Promise.all(
      accounts.map((account) => callTool("create_note", { account, kind: "meeting", text: `Met ${account}` })),
    );
    for (const [i, result] of results.entries()) {
      const note = result.structuredContent as Note;
      expect(note.account).toBe(accounts[i]);
      expect(note.text).toBe(`Met ${accounts[i]}`);
    }
    expect(new Set(results.map((r) => (r.structuredContent as Note).id)).size).toBe(20);
  });
});
