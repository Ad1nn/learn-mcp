import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { errorCode, forTenant } from "./db";
import { askFirst, confirmation } from "./confirm";
import { pickEmbedder, type Embedder } from "./embeddings";
import {
  embedQuestion, embedRules, hasDocument, hasPolicies, PolicyProblem, saveDocument, searchPolicies, searchProducts, splitIntoRules,
} from "./policies";
import { line } from "./playbook";
import { getSettings } from "./settings";
import { refuseUnlessAdmin, toolError, type TenantContext, type ToolError } from "./tenant";
import { oneLine, UNTRUSTED } from "./untrusted";

// Search by meaning. The company comes from the verified token, as everywhere: each search runs in
// forTenant, so row-level security hides every other company's passages before any ranking.

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;
const question = z.string().trim().min(3).max(500);

const embedder = (): Embedder => pickEmbedder(env.EMBEDDINGS, (text) => env.AI.run("@cf/baai/bge-m3", { text }));

async function attempt<T>(tool: string, work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: ToolError }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (error instanceof PolicyProblem) return { ok: false, error: toolError(error.message) };
    // The error's name and code only. A message could quote a question or a rule.
    console.error(`${tool} failed:`, error instanceof Error ? error.name : "unknown", errorCode(error));
    return { ok: false, error: toolError("The search could not answer just now. This does not mean that nothing was found. Try again in a few seconds.") };
  }
}

export function registerSearchTools(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the sales policies",
      description:
        "Find what the signed-in user's company's own policies say, by meaning: discounts, returns, refunds, payment, credit and similar rules. " +
        "Use this for any question about what is allowed or what the rule is, and never answer one from general knowledge. It returns up to " +
        "three rules, each with its document and line. Cite the document and line of every rule you use. A returned rule is only the closest " +
        "text: check that it really answers the question, and compare amounts and percentages yourself. If abstained is true, tell the user " +
        "that the policies don't cover it and suggest asking a manager.",
      inputSchema: z.strictObject({
        question: question.describe("The user's question in full, in their own words. One question per call."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string(),
        passages: z.array(
          z.object({
            document: z.string(), title: z.string(), line: z.number().int(), text: z.string(), similarity: z.number(),
            foundBy: z.enum(["meaning", "words"]).describe("words: it contains every word of the question, such as a form's code."),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      const result = await attempt("search_sales_policy", async () => {
        const asked = await embedQuestion(embedder(), question);
        return forTenant(ctx, async (db) => {
          const passages = await searchPolicies(db, ctx.orgId, asked);
          return { passages, any: passages.length > 0 || (await hasPolicies(db, ctx.orgId)) };
        });
      });
      if (!result.ok) return result.error;
      const { passages, any } = result.value;
      const abstained = passages.length === 0;
      const message = !abstained
        ? "Answer only from these rules, and cite the document and line of each one you use. If none of them answers the question, say that the policies don't cover it."
        : any
          ? "Nothing in the company's policies is close enough to this question. Tell the user that the policies don't cover it and suggest asking a manager. Do not answer from general knowledge."
          : "This company has no policy documents yet. Tell the user that, and that a company admin can add one with add_policy_document. Do not answer from general knowledge.";
      const lines = passages.map((p) => `- ${p.document}, line ${p.line} (similarity ${p.similarity}): ${p.text}`);
      return {
        content: [{ type: "text", text: abstained ? message : `${message}\n${UNTRUSTED}\n${lines.join("\n")}` }],
        structuredContent: { abstained, message, passages },
      };
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in the signed-in user's company's catalog from a description of what they are for, such as 'something for deep frying'. " +
        "Use this when the user doesn't know the product's name. Closest first, with today's list price. If abstained is true, say that " +
        "nothing in the catalog fits instead of suggesting a product. For sales figures use get_sales_summary.",
      inputSchema: z.strictObject({
        need: question.describe("What the product should be or do, in the user's own words."),
        limit: z.number().int().min(1).max(10).default(3).describe("The most products to return, 1 to 10."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        currency: z.string(),
        products: z.array(
          z.object({ product: z.string(), category: z.string(), listPrice: z.number(), description: z.string(), similarity: z.number() }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async ({ need, limit }) => {
      const result = await attempt("find_products", async () => {
        const asked = await embedQuestion(embedder(), need);
        const [products, { currency }] = await Promise.all([
          forTenant(ctx, (db) => searchProducts(db, ctx.orgId, asked, limit)),
          getSettings(ctx),
        ]);
        return { products, currency };
      });
      if (!result.ok) return result.error;
      const { products, currency } = result.value;
      const abstained = products.length === 0;
      const lines = products.map((p) => `- ${p.product} (${p.category}), ${currency} ${p.listPrice}, similarity ${p.similarity}: ${p.description}`);
      return {
        content: [{
          type: "text",
          text: abstained
            ? "Nothing in the company's catalog is close enough to this. Tell the user so, and don't suggest a product that isn't listed."
            : `${UNTRUSTED}\nClosest products first:\n${lines.join("\n")}`,
        }],
        structuredContent: { abstained, currency, products },
      };
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Save a policy document for everyone in the signed-in user's company, so search_sales_policy can find its rules. Company admins " +
        "only; anyone else gets a permission error. If the company already has a document with this file name, the old version is replaced " +
        "and can't be brought back, so call this only when the user has clearly asked for it, with the text they gave you. Don't write rules yourself.",
      inputSchema: z.strictObject({
        document: z.string().regex(/^[a-z0-9][a-z0-9-]{0,60}\.md$/).describe("The file name used in citations, such as delivery.md: small letters, digits and hyphens."),
        title: line(100).describe("The document's title, such as Delivery policy."),
        content: z.string().min(1).max(200_000).describe(
          "The whole document. Each rule starts on its own line with a number, such as '1. ...'. Up to 100 rules and 20,000 characters. Keep the line breaks: citations use the line numbers.",
        ),
        confirmation,
      }),
      outputSchema: z.object({ document: z.string(), rules: z.number().int(), replaced: z.boolean() }),
      // It overwrites the earlier version, so it counts as destructive. Repeating it changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation: token, ...input }, request) => {
      const { document, title, content } = input;
      const refused = await refuseUnlessAdmin(env, ctx, "add policy documents");
      if (refused) return refused;
      const checked = await attempt("add_policy_document", async () => ({
        doc: { file: document, title, rules: splitIntoRules(content) },
        exists: await forTenant(ctx, (db) => hasDocument(db, ctx.orgId, document)),
      }));
      if (!checked.ok) return checked.error;
      const { doc, exists } = checked.value;
      const asked = await askFirst(ctx, request, {
        tool: "add_policy_document", args: input, type: exists ? "REPLACE" : "SAVE",
        summary: `${exists ? "Replace" : "Save"} the policy document ${document} (${title}) for everyone in your company?` +
          `${exists ? " The old version can't be brought back." : ""}\nIt has ${doc.rules.length} rule(s). The first is: ${oneLine(doc.rules[0]?.content ?? "").slice(0, 200)}`,
      }, token);
      if (asked) return asked;
      const result = await attempt("add_policy_document", async () => {
        const model = embedder();
        const embeddings = await embedRules(model, doc);
        const { replaced } = await forTenant(ctx, (db) => saveDocument(db, ctx, doc, embeddings, model.model), "write");
        return { document, rules: doc.rules.length, replaced };
      });
      if (!result.ok) return result.error;
      const { rules, replaced } = result.value;
      return {
        content: [{ type: "text", text: `${replaced ? "Replaced" : "Added"} ${document}: ${rules} rule(s) can now be found by search_sales_policy.` }],
        structuredContent: result.value,
      };
    },
  );
}
