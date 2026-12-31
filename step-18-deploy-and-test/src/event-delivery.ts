import { env } from "cloudflare:workers";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { BACKGROUND, saveAudit } from "./audit";
import { findRole } from "./auth";
import { callbackProblem, resolvesToPublicHost } from "./callback-url";
import { forTenant } from "./db";
import { makeCursor, markPublished, readWaitingEvents } from "./events";
import { memberIds } from "./members";
import { errorCode, logProblem, observeJob, traced } from "./observe";
import { tenantEnvelope, tenantEnvelopeSchema, tenantFromEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";
import { userState } from "./user-state";

// Sends events to subscribed apps, in the background. Three kinds of message share one queue:
//
// - publish: "this company has new events". The consumer reads the outbox, asks the UserState
//   object of each member which of the events they subscribed to, and queues one deliver message
//   for each match. A slow app then delays only its own messages.
// - deliver: "send this event to this subscription".
// - end: "this person left the company". Tells their apps, and forgets their subscriptions.
//
// A queue delivers AT LEAST once, so all of it is safe to run twice.

type Who = Pick<TenantContext, "orgId" | "userId">;

const messageSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("publish"), tenant: tenantEnvelopeSchema }),
  z.strictObject({ kind: z.literal("deliver"), tenant: tenantEnvelopeSchema, subscriptionId: z.string(), eventId: z.string() }),
  z.strictObject({ kind: z.literal("end"), tenant: tenantEnvelopeSchema }),
]);
export type EventMessage = z.infer<typeof messageSchema>;

const sendToQueue = <T>(send: () => Promise<T>) => traced("queue.send", { queue: "events" }, send);

// ---------------------------------------------------------------- ringing the bell

// Called after an order is saved. If it fails, nothing is lost: the event is in the outbox, and
// goes out with the company's next order or with the hourly check below. So it never throws.
export async function announceEvents(who: Who): Promise<void> {
  await sendToQueue(() => env.EVENTS.send({ kind: "publish", tenant: tenantEnvelope(who) } satisfies EventMessage)).catch((error: unknown) => {
    logProblem("The events queue could not be reached. The next check will publish the events", error);
  });
}

export async function queueDeliveries(who: Who, matches: { subscriptionId: string; eventId: string }[]): Promise<void> {
  // A queue takes at most 100 messages at a time.
  for (let i = 0; i < matches.length; i += 100) {
    await sendToQueue(() => env.EVENTS.sendBatch(matches.slice(i, i + 100).map((match) => ({ body: { kind: "deliver", tenant: tenantEnvelope(who), ...match } satisfies EventMessage }))));
  }
}

export async function announceDeparture(who: Who): Promise<void> {
  await sendToQueue(() => env.EVENTS.send({ kind: "end", tenant: tenantEnvelope(who) } satisfies EventMessage));
}

// The hourly check. No person is behind it, so its messages carry the name of a service instead
// of a user. All they can cause is that a company's own saved events are sent.
export async function sweepEvents(): Promise<void> {
  let after = "";
  for (;;) {
    const { results } = await env.AUTH_DB.prepare("SELECT id FROM organization WHERE id > ?1 ORDER BY id LIMIT 100").bind(after).all<{ id: string }>();
    if (results.length === 0) return;
    await env.EVENTS.sendBatch(results.map(({ id }) => ({ body: { kind: "publish", tenant: tenantEnvelope({ orgId: id, userId: "service:event-sweep" }) } satisfies EventMessage })));
    after = results.at(-1)!.id;
  }
}

// ------------------------------------------------------------------- the consumers

// Cloudflare calls this (from index.ts) with messages from the events queue or its dead-letter queue.
export async function consumeEvents(batch: MessageBatch): Promise<void> {
  const deadLetters = batch.queue.endsWith("-dlq");
  // Side by side, so one slow app doesn't hold up the others in the batch.
  await Promise.all(batch.messages.map(async (message) => {
    const parsed = messageSchema.safeParse(message.body);
    if (!parsed.success) {
      logProblem("Dropped a malformed queue message", undefined, { queue: batch.queue, messageId: message.id });
      return message.ack();
    }
    const work = parsed.data;
    const { orgId, userId, requestId } = work.tenant;
    await observeJob("queue_message", `events.${work.kind}`, { requestId, orgId, userId, queue: batch.queue, attempt: message.attempts }, async () => {
      try {
        if (deadLetters) await giveUp(work);
        else if (work.kind === "publish") await publish(work.tenant);
        else if (work.kind === "deliver") await deliver(work.tenant, work.subscriptionId, work.eventId);
        else await endSubscriptions(work.tenant);
        message.ack();
        return deadLetters ? "gave_up" : "ok";
      } catch (error) {
        // DeliveryFailed holds only our own word for the reason, never the app's answer.
        const reason = error instanceof DeliveryFailed ? error.reason : errorCode(error);
        logProblem("An event message failed", error, { reason, kindOfMessage: work.kind, attempt: message.attempts });
        message.retry({ delaySeconds: deadLetters ? 300 : 10 * 3 ** Math.min(message.attempts - 1, 3) });
        return "retry";
      }
    }, (outcome) => outcome);
  }));
}

const EVENTS_AT_ONCE = 100;

async function publish(tenant: TenantEnvelope): Promise<void> {
  const who = await tenantFromEnvelope(tenant);
  for (;;) {
    const events = await forTenant(who, (db) => readWaitingEvents(db, who.orgId, EVENTS_AT_ONCE));
    if (events.length === 0) return;
    // Only people who are in the company NOW are asked. Someone removed a moment ago gets nothing.
    for (const userId of await memberIds(env, who.orgId)) {
      const member = { orgId: who.orgId, userId };
      await queueDeliveries(member, await userState(member).acceptEvents(events));
    }
    // Last. If we stop before this, everything above runs again, and changes nothing the second time.
    await forTenant(who, (db) => markPublished(db, who.orgId, events.map((e) => e.position)), "write");
    // The person whose order it was, or the hourly check under its own name.
    await saveAudit(who, { actor: tenant.userId, app: BACKGROUND, action: "events.publish", result: "ok" });
    if (events.length < EVENTS_AT_ONCE) return;
  }
}

async function deliver(tenant: TenantEnvelope, subscriptionId: string, eventId: string): Promise<void> {
  // Asked again right before sending: they may have left since the event was published.
  if (!(await findRole(env, tenant.userId, tenant.orgId))) return endSubscriptions(tenant);
  const state = userState(tenant);
  const delivery = await state.openDelivery(subscriptionId, eventId);
  // Already delivered, or the subscription has ended.
  if (!delivery) return;
  const { event, cursorPosition, ...to } = delivery;
  const answer = await post(to, {
    eventId: event.eventId, name: event.name, timestamp: event.timestamp, data: event.data, cursor: makeCursor(cursorPosition),
  });
  // 410 and 413 mean "don't send this one again".
  if (!answer.ok && answer.status !== 410 && answer.status !== 413) throw new DeliveryFailed(answer.reason);
  await state.closeDelivery(subscriptionId, eventId);
}

async function endSubscriptions(tenant: TenantEnvelope): Promise<void> {
  // They may have been invited back before this message was handled.
  if (await findRole(env, tenant.userId, tenant.orgId)) return;
  for (const { id, url, secrets } of await userState(tenant).endAllSubscriptions()) {
    // One try. If the app misses it, it finds out when it next refreshes: that is refused.
    await post({ subscriptionId: id, url, secrets, messageId: newMessageId("terminated") }, {
      type: "terminated", error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } },
    });
  }
}

// After every try failed. The event stays in the outbox: an app that comes back with its cursor,
// or asks list_recent_events, still gets it.
async function giveUp(work: EventMessage): Promise<void> {
  if (work.kind === "deliver") await userState(work.tenant).closeDelivery(work.subscriptionId, work.eventId);
  else logProblem("Gave up on an event message", undefined, { kindOfMessage: work.kind });
}

// ------------------------------------------------------------------- one web request

// The only reasons an app may hear. Its own answer is never repeated: otherwise a caller could use
// us to read what some address says.
export type FailureReason = "connection_refused" | "timeout" | "http_4xx" | "http_5xx" | "challenge_failed";
class DeliveryFailed extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason);
  }
}
type Target = { subscriptionId: string; url: string; secrets: string[]; messageId: string };
type Answer = { ok: true; body: string } | { ok: false; reason: FailureReason; status?: number };

const WAIT_MS = 5_000;
export const newMessageId = (kind: string) => `msg_${kind}_${crypto.randomUUID().replaceAll("-", "")}`;

async function post({ subscriptionId, url, secrets, messageId }: Target, content: object, readAnswer = false): Promise<Answer> {
  const body = JSON.stringify(content);
  // New for every try, because receivers refuse a signature that is over 5 minutes old.
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signatures = await Promise.all(secrets.map((secret) => sign(secret, `${messageId}.${timestamp}.${body}`)));
  try {
    if (callbackProblem(url, env.BETTER_AUTH_URL) || !(await resolvesToPublicHost(new URL(url).hostname))) return { ok: false, reason: "connection_refused" };
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "webhook-id": messageId, "webhook-timestamp": timestamp, "webhook-signature": signatures.join(" "),
        "X-MCP-Subscription-Id": subscriptionId,
      },
      body,
      // A redirect could lead to an address we never checked.
      redirect: "manual",
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const text = readAnswer && response.ok ? await readStart(response) : "";
    if (!readAnswer || !response.ok) await response.body?.cancel();
    if (response.ok) return { ok: true, body: text };
    return { ok: false, reason: response.status >= 500 ? "http_5xx" : "http_4xx", status: response.status };
  } catch (error) {
    return { ok: false, reason: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "connection_refused" };
  }
}

// At most 4 KB, so nobody can fill our memory with a huge answer.
async function readStart(response: Response): Promise<string> {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body ?? []) {
    text += decoder.decode(chunk as Uint8Array, { stream: true });
    if (text.length > 4_096) break;
  }
  return text;
}

// The Standard Webhooks signature: the app checks it with the secret it gave us, and so knows that
// the message is ours and unchanged.
export async function sign(secret: string, text: string): Promise<string> {
  const bytes = Uint8Array.from(atob(secret.slice("whsec_".length)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
}

// Before the first event goes to a new address, whoever runs it must show that they want them, by
// repeating a random word. Otherwise anyone could aim our events at a stranger's website.
export async function verifyCallback(subscriptionId: string, url: string, secret: string): Promise<FailureReason | null> {
  const challenge = crypto.randomUUID() + crypto.randomUUID();
  const answer = await post({ subscriptionId, url, secrets: [secret], messageId: newMessageId("verification") }, { type: "verification", challenge }, true);
  if (!answer.ok) return answer.reason;
  try {
    const given = Buffer.from(z.object({ challenge: z.string() }).parse(JSON.parse(answer.body)).challenge);
    const wanted = Buffer.from(challenge);
    return given.length === wanted.length && timingSafeEqual(given, wanted) ? null : "challenge_failed";
  } catch {
    return "challenge_failed";
  }
}
