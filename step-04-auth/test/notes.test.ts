import { beforeAll, describe, expect, it } from "vitest";
import { newSignedInUser, type SignedIn } from "./auth";
import { callTool, type Note } from "./mcp";

// Every call needs a signed-in user from step 4 on.
let user: SignedIn;
beforeAll(async () => {
  user = await newSignedInUser("rep");
});

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool(user.token, "create_note", {
      account: "Karachi Foods",
      kind: "call",
      text: "Called Ali, wants a price list on Friday.",
    });
    expect(created.isError).toBeFalsy();
    const note = created.structuredContent as Note;
    expect(note.account).toBe("Karachi Foods");

    const read = await callTool(user.token, "get_note", { id: note.id });
    expect((read.structuredContent as Note).text).toBe("Called Ali, wants a price list on Friday.");

    const listed = await callTool(user.token, "list_notes", {});
    const ids = (listed.structuredContent as { notes: { id: string }[] }).notes.map((n) => n.id);
    expect(ids).toContain(note.id);

    const deleted = await callTool(user.token, "delete_note", { id: note.id });
    expect(deleted.structuredContent).toEqual({ deleted: true, id: note.id });

    // Gone now, and the error tells the model what to do next.
    const missing = await callTool(user.token, "get_note", { id: note.id });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain("list_notes");
  });

  it("rejects a kind outside the enum with a clear error instead of saving it", async () => {
    const result = await callTool(user.token, "create_note", { account: "Karachi Foods", kind: "phone", text: "Hi" });
    expect(result.isError).toBe(true);
  });

  it("rejects an ID that is not a UUID", async () => {
    const result = await callTool(user.token, "get_note", { id: "note-1" });
    expect(result.isError).toBe(true);
  });

  it("pages through notes with a cursor", async () => {
    for (let i = 0; i < 3; i++) {
      await callTool(user.token, "create_note", { account: `Account ${i}`, kind: "email", text: `Email ${i}` });
    }
    const first = (await callTool(user.token, "list_notes", { limit: 2 })).structuredContent as {
      notes: unknown[];
      nextCursor: string | null;
    };
    expect(first.notes).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = (await callTool(user.token, "list_notes", { limit: 2, cursor: first.nextCursor })).structuredContent as {
      notes: unknown[];
    };
    expect(second.notes.length).toBeGreaterThan(0);
  });

  it("keeps 20 concurrent create_note calls apart (nothing shared in memory)", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);
    const results = await Promise.all(
      accounts.map((account) => callTool(user.token, "create_note", { account, kind: "meeting", text: `Met ${account}` })),
    );
    for (const [i, result] of results.entries()) {
      const note = result.structuredContent as Note;
      expect(note.account).toBe(accounts[i]);
      expect(note.text).toBe(`Met ${accounts[i]}`);
    }
    expect(new Set(results.map((r) => (r.structuredContent as Note).id)).size).toBe(20);
  });
});
