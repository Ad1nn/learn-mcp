import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { logProblem, traced } from "./observe";
import { CsvProblem, IMPORT_COLUMNS, MAX_BYTES, MAX_ROWS, readOrdersCsv, type CsvRow } from "./csv";
import { askFirst, confirmation } from "./confirm";
import { forTenant } from "./db";
import { hashRows, importStatusSchema, messagesFor, readImport, startImport } from "./imports";
import { refuseUnlessAdmin, toolError, type TenantContext } from "./tenant";
import { oneLine, UNTRUSTED } from "./untrusted";

const NOT_STARTED =
  "The import could not be started just now. Call bulk_import_orders again in a few seconds with exactly the same file: rows that were already taken are not saved twice.";

export function registerImportTools(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from a CSV file",
      description:
        "Import many past orders at once from CSV text, for the signed-in user's company. Company admins only; anyone else gets a permission " +
        "error. Use it only when the user gives a file or a table of orders and asks to import it. For one order use create_order. The first " +
        `line must be: ${IMPORT_COLUMNS.join(",")}. Each following line becomes one order for one product, at the unit_price in the file. ` +
        `Limits: ${MAX_ROWS} orders and ${MAX_BYTES / 1000} KB. Pass the rows exactly as the user gave them: don't correct, drop or invent any, because ` +
        "bad rows are reported by row number. Customers and products must already exist. The orders are saved in the background and can't be " +
        "deleted by any tool. Sending exactly the same file again is safe: the server recognises it and saves no order twice. This answers at once with an import ID: give it to get_import_status to see the result.",
      inputSchema: z.strictObject({
        // Looser than the real limit, which readOrdersCsv checks and explains better.
        csv: z.string().min(1).max(5 * MAX_BYTES).describe("The whole CSV text, header included. Dates as YYYY-MM-DD, prices as plain numbers."),
        confirmation,
      }),
      outputSchema: z.object({
        importId: z.string(),
        outcome: z.enum(["started", "continued", "already_imported"]),
        rows: z.number(),
      }),
      // Only adds orders. The same file twice is recognised, so repeating a call adds nothing.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ csv, confirmation: token }, request) => {
      const refused = await refuseUnlessAdmin(env, ctx, "import orders");
      if (refused) return refused;

      let rows: CsvRow[];
      try {
        rows = readOrdersCsv(csv);
      } catch (error) {
        if (error instanceof CsvProblem) return toolError(error.message);
        throw error;
      }
      const fileHash = await hashRows(rows);
      const asked = await askFirst(ctx, request, {
        tool: "bulk_import_orders", args: { fileHash }, type: "IMPORT",
        summary: `Import ${rows.length} order(s) from this file into your company's records? They can't be deleted afterwards.\n` +
          `The first row is: ${oneLine(rows[0]!.cells.join(", ")).slice(0, 300)}`,
      }, token);
      if (asked) return asked;
      try {
        const { importId, outcome, startedByYou } = await forTenant(
          ctx, (db) => startImport(db, ctx, fileHash, rows.length, crypto.randomUUID()), "write");
        const structuredContent = { importId, outcome, rows: rows.length };
        if (outcome === "already_imported" || !startedByYou) {
          const who = startedByYou ? "you" : "a colleague";
          const text = `Nothing new was imported: ${who} already sent this exact file, as import ${importId}. ` +
            (startedByYou ? "Use get_import_status to see its result. " : "Only that colleague can see its status. ") +
            "To import rows that failed, send a file with only those rows, corrected.";
          return { content: [{ type: "text", text }], structuredContent };
        }
        // The import is saved before its messages are sent, so the consumer always finds it.
        await traced("queue.send", { queue: "order-imports" }, () => env.ORDER_IMPORTS.sendBatch(messagesFor(ctx, importId, rows).map((body) => ({ body }))));
        const text = `Import ${importId} ${outcome === "started" ? "has started" : "was already started and goes on"}: ${rows.length} row(s) are being saved ` +
          "in the background, usually within a minute. Nothing is confirmed yet. Use get_import_status to see how many worked.";
        return { content: [{ type: "text", text }], structuredContent };
      } catch (error) {
        logProblem("bulk_import_orders failed", error);
        return toolError(NOT_STARTED);
      }
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check an order import",
      description:
        "Show how far one of the signed-in user's own order imports is: rows saved, rows failed with the reasons, rows still waiting, and " +
        "whether it is finished. Use it after bulk_import_orders, or when the user asks about an import. While it is running, tell the user " +
        "and check again when they ask, not in a loop.",
      inputSchema: z.strictObject({
        importId: z.uuid().optional().describe("The import ID from bulk_import_orders. Leave out for the user's latest import."),
      }),
      outputSchema: importStatusSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ importId }) => {
      try {
        const status = await forTenant(ctx, (db) => readImport(db, ctx, importId));
        if (!status) return toolError(importId ? "You have no import with that ID. Leave importId out to see your latest one." : "You haven't imported any orders yet.");
        const { rowsDone, rowsFailed, rowsWaiting, totalRows, failures, moreReasons } = status;
        const lines = failures.map((f) => `- ${f.reason}: ${f.count} row(s), row ${f.rows}`);
        const text =
          `Import ${status.importId} is ${status.status}. Of ${totalRows} row(s): ${rowsDone} saved, ${rowsFailed} failed, ${rowsWaiting} waiting.` +
          // Cloudflare's free plan keeps a queued message for 24 hours.
          (rowsWaiting > 0 && Date.now() - Date.parse(status.startedAt) > 86_400_000
            ? " It started over a day ago, so the waiting rows were lost. Import the same file again to go on where it stopped." : "") +
          (lines.length > 0
            ? `\n${UNTRUSTED}\nFailed rows (the header is row 1):\n${lines.join("\n")}${moreReasons ? `\nand ${moreReasons} more reason(s)` : ""}` +
              "\nTo fix them, import a new file with only these rows, corrected."
            : "");
        return { content: [{ type: "text", text }], structuredContent: status };
      } catch (error) {
        logProblem("get_import_status failed", error);
        return toolError("The sales database could not answer just now. Try again in a few seconds.");
      }
    },
  );
}
