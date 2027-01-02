import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, inputResponse,
  type CallToolResult, type ClientCapabilities, type InputRequiredResult, type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { toolError, type TenantContext } from "./tenant";
import { UNTRUSTED } from "./untrusted";
import { refuseIfTooManyWrites, userState } from "./user-state";

// Asking the person before something that destroys, can't be undone or lets someone in.
//
// - An app that can show forms: the tool answers input_required with a form. The person types a
//   word, and the app calls the tool again with the answer and our sealed requestState. The model
//   never sees either.
// - Any other app: the tool answers with a summary and a sealed token, and does nothing. A second
//   call must send the token back. LIMIT: here the model passes the token on, so it proves that
//   nothing changed in between, not that a person said yes.
//
// This server remembers nothing between the two calls except which approvals were used.

export const APPROVAL_SECONDS = 5 * 60;
const FIELD = "confirm";

// The extra input of every tool that asks. It is not part of what is approved.
export const confirmation = z.string().max(2000).optional()
  .describe("Leave this out. Only if an earlier answer of this tool gave you a confirmation token AND the user then said yes, pass that token here.");

export type Question = {
  tool: string;
  // The tool's checked arguments, without the confirmation.
  args: Record<string, unknown>;
  // Exactly what will happen, in words for the person.
  summary: string;
  // What the person types to agree: a word, or the thing it is about.
  type: string;
};

// An empty elicitation object means forms, the only kind there was at first.
export function showsForms(request: ServerContext): boolean {
  const capabilities = (request.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  const elicitation = capabilities?.elicitation;
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

const NOT_VALID =
  "This confirmation can't be used: it is too old, was changed, belongs to something else, or the details have changed since it was given. " +
  "Nothing was done. Call the tool again without a confirmation, so the user is asked again.";

// Null: the person agreed to exactly this, so go ahead now. Anything else is the tool's answer.
// Call it after the checks on the person and the input, and right before the action.
export async function askFirst(
  ctx: TenantContext, request: ServerContext, question: Question, token: string | undefined,
): Promise<CallToolResult | InputRequiredResult | null> {
  const forms = showsForms(request);
  const seal = createRequestStateCodec<{ id: string }>({
    key: env.CONFIRMATION_SECRET,
    ttlSeconds: APPROVAL_SECONDS,
    // What an approval is tied to. The codec seals only what this returns. The summary is in it, so
    // if a price or a draft changed after the person read it, their yes no longer counts.
    // "form" or "token": a state from a form can't be passed on by a model as a token.
    bind: () => JSON.stringify([forms ? "form" : "token", ctx.orgId, ctx.userId, question.tool, question.args, question.summary]),
  });
  const ask = async () => {
    const sealed = await seal.mint({ id: crypto.randomUUID() }, request);
    return forms ? askWithForm(question, sealed) : askInChat(question, sealed);
  };

  const response = inputResponse(request.mcpReq.inputResponses, FIELD);
  const state = forms ? request.mcpReq.requestState<string>() : token;
  // An answer without its sealed state proves nothing.
  if (state === undefined) return forms && response.kind !== "missing" ? toolError(NOT_VALID) : ask();

  let id: string;
  try {
    ({ id } = await seal.verify(state, request));
  } catch {
    return toolError(NOT_VALID);
  }
  if (forms) {
    if (response.kind !== "elicit") return ask();
    if (response.action !== "accept") return toolError("The user did not agree, so nothing was done. Don't try again unless they ask for it.");
    const typed = response.content?.[FIELD];
    if (typeof typed !== "string" || typed.trim().toLowerCase() !== question.type.toLowerCase()) {
      return toolError(`Nothing was done, because the user did not type "${question.type}". Call the tool again if they still want this.`);
    }
  }
  const limited = await refuseIfTooManyWrites(ctx);
  if (limited) return limited;
  // The seal alone would let one yes record the same order again and again for five minutes.
  const fresh = await userState(ctx).useApproval(id, Date.now() + APPROVAL_SECONDS * 1000).catch(() => null);
  if (fresh === null) return toolError("The confirmation could not be checked just now, so nothing was done. Try again in a few seconds.");
  return fresh ? null : toolError("This confirmation was already used, and works only once. Check whether the action was done before asking the user again.");
}

function askWithForm({ summary, type }: Question, requestState: string): InputRequiredResult {
  return inputRequired({
    requestState,
    inputRequests: {
      [FIELD]: inputRequired.elicit({
        message: `${summary}\n\nTo go ahead, type: ${type}`,
        requestedSchema: z.object({ [FIELD]: z.string().max(200).describe(`Type ${type} to confirm`) }),
      }),
    },
  });
}

// Marked as an error because the tool did not do its work, and because a tool with an output schema
// may leave that output out only then.
function askInChat({ tool, summary }: Question, token: string): CallToolResult {
  return {
    isError: true,
    content: [{
      type: "text",
      text: `NOT DONE YET: this needs the user's approval.\n${UNTRUSTED}\n${summary}\n\nShow the user what will happen and ask whether to go ahead. Only if they say ` +
        `yes, call ${tool} again with the same arguments and confirmation set to the token below. It works once, for ${APPROVAL_SECONDS / 60} minutes, and only for exactly this.\n${token}`,
    }],
    // For the order form, which asks the person itself.
    structuredContent: { confirmation: { summary, token } },
  };
}
