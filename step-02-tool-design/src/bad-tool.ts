// A DELIBERATELY BAD TOOL, for comparison only. It is never registered on the server.
// See tool-design-comparison.md for why every line of it makes the model call it wrongly.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    // Vague name: "notes" matches almost any request, and says nothing about what it does.
    "notes",
    {
      // No title and no description: the model has to guess from the name alone.
      inputSchema: z.object({
        // One tool for every action, chosen by a free-text string: "list", "show", "remove"...
        action: z.string(),
        // Loose: any string, any length, optional. Is it an ID? An account? The note text?
        data: z.string().optional(),
      }),
      // No outputSchema and no annotations: the host can't tell a read from a delete.
    },
    async ({ action, data }) => {
      // Opaque error the model can't recover from.
      if (action !== "list" && !data) throw new Error("ERR_400");
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, action, data }) }] };
    },
  );
}
