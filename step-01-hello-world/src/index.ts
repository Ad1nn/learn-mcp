import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Builds a brand-new MCP server for ONE request. Because nothing is shared,
// two users calling at the same moment can never see each other's data.
function buildServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Say hello to a person by name. Use this when the user asks you to greet, welcome or say hi to someone.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("The person's name, for example \"Adan\"."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      // Text for the model to read, plus the same data as structured JSON.
      return { content: [{ type: "text", text: greeting }], structuredContent: { greeting } };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time in a timezone. Use this when the user asks what time or date it is somewhere.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .default("UTC")
          .describe("An IANA timezone name such as \"Asia/Karachi\" or \"Europe/London\". Defaults to UTC."),
      }),
      outputSchema: z.object({ timezone: z.string(), iso: z.string(), local: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const now = new Date();
      let local: string;
      try {
        // Intl throws a RangeError for a zone it does not know.
        local = now.toLocaleString("en-GB", { timeZone: timezone, dateStyle: "full", timeStyle: "long" });
      } catch {
        // A clear, recoverable error: the model can read it and try again with a valid zone.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${timezone}" is not a valid IANA timezone. Try a name like "Asia/Karachi", "America/New_York" or "UTC".`,
            },
          ],
        };
      }
      const result = { timezone, iso: now.toISOString(), local };
      return { content: [{ type: "text", text: `It is ${local} in ${timezone}.` }], structuredContent: result };
    },
  );

  return server;
}

// Created once when the Worker starts. It holds no request data:
// it just calls buildServer() for every request that reaches /mcp.
const mcpHandler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
