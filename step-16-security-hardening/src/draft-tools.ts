import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { errorCode, forTenant } from "./db";
import { askFirst, confirmation } from "./confirm";
import { announceEvents } from "./event-delivery";
import { checkNames, OrderProblem, pricesOf, submitDraftOrder } from "./orders";
import { line } from "./playbook";
import { getSettings } from "./settings";
import { toolError, type TenantContext, type ToolError } from "./tenant";
import { oneLine, UNTRUSTED } from "./untrusted";
import { MAX_DRAFT_LINES, MAX_QUANTITY, refuseIfTooManyWrites, userState, type Draft } from "./user-state";
import { createdOrderSchema } from "./widget-data";

// An order put together over several messages. The draft lives in the user's Durable Object
// (src/user-state.ts) and becomes a real order in Neon only with submit_draft.

const personTypedName = line(200);

const draftSchema = z.object({
  empty: z.boolean(),
  customer: z.string().nullable(),
  orderDate: z.string().nullable().describe("null means the day it is submitted."),
  currency: z.string(),
  items: z.array(z.object({ product: z.string(), quantity: z.number().int(), unitPrice: z.number().nullable(), amount: z.number().nullable() })),
  total: z.number().nullable(),
  beingSubmitted: z.boolean(),
});
type DraftView = z.infer<typeof draftSchema>;

const SUBMIT_UNKNOWN =
  "The server lost the connection while saving, so it isn't known whether the order was recorded. Call submit_draft again in a few seconds: " +
  "that is safe, because one draft can never be recorded as two orders. Don't use create_order for it.";

// As in sales-tools.ts: an OrderProblem is for the person, anything else is logged by code only.
async function attempt<T>(tool: string, work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: ToolError }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (error instanceof OrderProblem) return { ok: false, error: toolError(error.message) };
    console.error(`${tool} failed:`, errorCode(error));
    return { ok: false, error: toolError("That could not be done just now. Use view_draft to see what the draft holds before trying again.") };
  }
}

export function registerDraftTools(server: McpServer, ctx: TenantContext): void {
  // Prices are looked up each time and never stored in the draft, so it can't show an old one.
  async function show(draft: Draft | null): Promise<DraftView> {
    const items = draft?.items ?? [];
    const [{ currency }, prices] = await Promise.all([
      getSettings(ctx),
      items.length ? forTenant(ctx, (db) => pricesOf(db, ctx.orgId, items.map((i) => i.product))) : new Map<string, number>(),
    ]);
    const lines = items.map(({ product, quantity }) => {
      const unitPrice = prices.get(product) ?? null;
      return { product, quantity, unitPrice, amount: unitPrice === null ? null : Math.round(unitPrice * 100) * quantity / 100 };
    });
    const total = lines.reduce<number | null>((sum, l) => (sum === null || l.amount === null ? null : sum + Math.round(l.amount * 100)), 0);
    return {
      empty: draft === null, customer: draft?.customer?.name ?? null, orderDate: draft?.orderDate ?? null, currency,
      items: lines, total: total === null ? null : total / 100, beingSubmitted: draft?.submitting ?? false,
    };
  }

  function linesOf(view: DraftView): string {
    const lines = view.items.map((i) => `- ${oneLine(i.product)}: ${i.quantity} x ${i.unitPrice ?? "no price"} = ${i.amount ?? "unknown"}`);
    return `Customer: ${oneLine(view.customer ?? "not chosen yet")}. Date: ${view.orderDate ?? "the day it is submitted"}.\n` +
      `${lines.join("\n") || "No products yet."}\nTotal at today's prices: ${view.currency} ${view.total ?? "unknown"}.`;
  }

  function asText(view: DraftView): string {
    if (view.empty) return "There is no draft order. Use add_to_draft to start one.";
    return (
      `Draft order, NOT saved as an order yet${view.beingSubmitted ? ". It is being submitted: call submit_draft again to finish it" : ""}.\n${UNTRUSTED}\n${linesOf(view)}`
    );
  }

  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Add products, the customer or the date to the signed-in user's draft order, and start a draft if there is none. Use this when the user " +
        "builds an order over several messages. Nothing is recorded as an order until submit_draft. Each user has one draft per company, kept " +
        "between chats and cleared after 24 hours without changes. A quantity is ADDED to what the draft already has for that product, so send " +
        "only what is new and don't repeat a call that worked. To lower a quantity or take a product off, use clear_draft and add the rest " +
        "again. If the user gives a whole order at once and wants it recorded now, use create_order.",
      inputSchema: z
        .strictObject({
          customer: personTypedName.optional().describe("The customer's full name or email address. Replaces the draft's customer."),
          orderDate: z.iso.date().optional().describe("The day of the order, as YYYY-MM-DD, not in the future. Leave out for the day it is submitted."),
          items: z
            .array(z.strictObject({
              product: personTypedName.describe("The product's full name."),
              quantity: z.number().int().min(1).max(MAX_QUANTITY).describe("How many units to add, a whole number."),
            }))
            .max(MAX_DRAFT_LINES)
            .default([])
            .describe("The products to add."),
        })
        .refine((v) => v.customer !== undefined || v.orderDate !== undefined || v.items.length > 0, { message: "Give a customer, a date or at least one product." }),
      outputSchema: draftSchema,
      // It only adds, and repeating it adds the quantities again.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, orderDate, items }) => {
      const limited = await refuseIfTooManyWrites(ctx);
      if (limited) return limited;
      const added = await attempt("add_to_draft", async () => {
        // Check the names now, while the user is still talking about them, and not at the end.
        const checked = await forTenant(ctx, (db) => checkNames(db, ctx.orgId, { customer, orderDate, items }));
        return userState(ctx).addToDraft({ ...checked, orderDate });
      });
      if (!added.ok) return added.error;
      if (!added.value.ok) return toolError(added.value.problem);
      const { draft } = added.value;
      const view = await attempt("add_to_draft", () => show(draft));
      // The items ARE in the draft now, so this must not sound like a failure to repeat.
      if (!view.ok) return toolError("It was added to the draft, but the draft can't be shown just now. Don't add it again: use view_draft in a few seconds.");
      return { content: [{ type: "text", text: asText(view.value) }], structuredContent: view.value };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "Show the draft order",
      description:
        "Show the signed-in user's draft order: customer, date, products and the total at today's prices. Use this when the user asks what is on " +
        "the order so far, and before submit_draft. For orders that are already recorded use list_orders.",
      inputSchema: z.strictObject({}),
      outputSchema: draftSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const view = await attempt("view_draft", async () => show(await userState(ctx).getDraft()));
      if (!view.ok) return view.error;
      return { content: [{ type: "text", text: asText(view.value) }], structuredContent: view.value };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Throw away the draft order",
      description:
        "Throw away the signed-in user's whole draft order. It can't be brought back, so call this only when the user asks for it, or to rebuild " +
        "the draft with a correction they asked for. Recorded orders are not touched.",
      inputSchema: z.strictObject({ confirmation }),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation: token }, request) => {
      const before = await attempt("clear_draft", async () => userState(ctx).getDraft());
      if (!before.ok) return before.error;
      const draft = before.value;
      if (draft) {
        const asked = await askFirst(ctx, request, {
          tool: "clear_draft", args: { draft: draft.id }, type: "CLEAR",
          summary: `Throw away your draft order? It can't be brought back.\nCustomer: ${oneLine(draft.customer?.name ?? "not chosen yet")}.\n` +
            draft.items.map((i) => `- ${oneLine(i.product)}: ${i.quantity}`).join("\n"),
        }, token);
        if (asked) return asked;
      } else {
        const limited = await refuseIfTooManyWrites(ctx);
        if (limited) return limited;
      }
      const result = await attempt("clear_draft", async () => userState(ctx).clearDraft());
      if (!result.ok) return result.error;
      const old = result.value;
      const text = !old
        ? "There was no draft, so nothing changed."
        : old.submitting
          ? "The draft is cleared. It was being submitted and the result wasn't known, so check with list_orders whether the order was recorded."
          : "The draft is cleared. Nothing was recorded.";
      return { content: [{ type: "text", text }], structuredContent: { cleared: old !== null } };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Record the signed-in user's draft as a real order, at today's prices, and empty the draft. A recorded order can't be changed or deleted by " +
        "any tool, so show the draft with view_draft first and call this only when the user has clearly said to submit it. If the result was " +
        "unclear, calling it again is safe: one draft never becomes two orders.",
      inputSchema: z.strictObject({ confirmation }),
      outputSchema: createdOrderSchema.extend({ alreadyRecorded: z.boolean().describe("true: an earlier try had recorded this order, and nothing new was saved.") }),
      // It creates a permanent record but overwrites nothing. A repeat records nothing more.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation: token }, request) => {
      const state = userState(ctx);
      // Before the draft is locked, so that a problem here leaves it as it was.
      const settings = await attempt("submit_draft", () => getSettings(ctx));
      if (!settings.ok) return settings.error;
      const { currency } = settings.value;
      const before = await attempt("submit_draft", async () => state.getDraft());
      if (!before.ok) return before.error;
      const draft = before.value;
      // An unfinished draft goes straight on, because startSubmit says what is missing.
      if (draft?.customer && draft.items.length > 0) {
        const view = await attempt("submit_draft", () => show(draft));
        if (!view.ok) return view.error;
        const asked = await askFirst(ctx, request, {
          tool: "submit_draft", args: { draft: draft.id }, type: "SUBMIT",
          summary: `Record this draft as an order? It can't be changed or deleted afterwards.\n${linesOf(view.value)}`,
        }, token);
        if (asked) return asked;
      } else {
        const limited = await refuseIfTooManyWrites(ctx);
        if (limited) return limited;
      }
      // Only the draft the person has just agreed to: another chat may have changed it meanwhile.
      const started = await attempt("submit_draft", async () => state.startSubmit(draft?.changedAt ?? null));
      if (!started.ok) return started.error;
      if (!started.value.ok) return toolError(started.value.problem);
      const { id, customer, orderDate, items } = started.value.draft;

      let saved;
      try {
        const order = { customer: customer!.email, orderDate: orderDate ?? undefined, items };
        saved = await forTenant(ctx, (db) => submitDraftOrder(db, ctx, order, id), "write");
      } catch (error) {
        if (error instanceof OrderProblem) {
          // The order was refused, so we know nothing was saved: let the user correct the draft.
          await attempt("submit_draft", async () => state.finishSubmit(id, "refused"));
          return toolError(`${error.message} Nothing was recorded, and the draft is still there.`);
        }
        // Anything else may have happened after the order was saved. The draft stays locked.
        console.error("submit_draft failed:", errorCode(error));
        return toolError(SUBMIT_UNKNOWN);
      }
      // Only now, with the order safely in Neon, does the draft go. If this fails the order still
      // counts, and the next submit_draft finds it by the draft's ID and tidies up.
      const emptied = await attempt("submit_draft", async () => state.finishSubmit(id, "saved"));

      if (!saved.alreadyRecorded) await announceEvents(ctx);

      const { order, alreadyRecorded } = saved;
      const text =
        `${alreadyRecorded ? "An earlier try had already recorded this draft, so nothing new was saved. It is order" : "The draft is now order"} ` +
        `${order.orderNumber}, dated ${order.orderDate}.${emptied.ok ? "" : " The draft couldn't be emptied just now: call submit_draft once more before starting a new one."}\n` +
        `${UNTRUSTED}\nCustomer: ${oneLine(order.customer)}. Total: ${currency} ${order.total}.\n` +
        order.items.map((i) => `- ${oneLine(i.product)}: ${i.quantity} x ${i.unitPrice} = ${i.amount}`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { currency, ...order, alreadyRecorded } };
    },
  );
}
