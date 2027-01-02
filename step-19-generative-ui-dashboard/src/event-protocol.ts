import { env } from "cloudflare:workers";
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { logProblem } from "./observe";
import { callbackProblem } from "./callback-url";
import { forTenant } from "./db";
import { queueDeliveries, verifyCallback } from "./event-delivery";
import { EVENT_NAMES, EVENT_TYPES, makeCursor, readCursor, readEventsAfter, startingPoint, type EventName } from "./events";
import { needScope } from "./scopes";
import type { TenantContext } from "./tenant";
import { MAX_SUBSCRIPTIONS, userState } from "./user-state";

// The MCP Events extension (https://modelcontextprotocol.io/extensions/events/overview, Beta).
// The app calls these methods by itself. The model sees only the events that arrive.
//
// An app can get events in two ways:
// - poll: it asks events/poll again and again, with a cursor. We remember nothing about it.
// - webhook: it gives us an address with events/subscribe, and we send events there.
// The third way, push (events/stream), is not offered: it holds a request open for each subscriber.
//
// The SDK has no helper for this extension yet, so the messages are written out here.

const EVENTS = "io.modelcontextprotocol/events";
const POLL_EVERY_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SHORTEST_MS = 5 * 60 * 1000;
const REPLAY_AT_MOST = 100;

// The extension's own error codes.
const NOT_FOUND = -32023;
const RESOURCE_EXHAUSTED = -32025;
const UNSUPPORTED = -32026;
const CALLBACK_FAILED = -32027;

const problem = (code: number, message: string, data?: Record<string, unknown>) => new ProtocolError(code, message, data);

// Neither event has filters, so the only valid arguments are none.
const target = z.object({ name: z.string().max(100), arguments: z.strictObject({}).nullish() });
const position = { cursor: z.string().max(200).nullish(), maxAgeMs: z.number().int().min(0).nullish() };
const pollParams = target.extend({ ...position, maxEvents: z.number().int().min(1).nullish() });
const subscribeParams = target.extend({
  ...position,
  delivery: z.object({ mode: z.string(), url: z.string(), secret: z.string() }),
  ttlMs: z.number().int().min(0).nullish(),
});
const unsubscribeParams = target.extend({ delivery: z.object({ url: z.string() }) });

export function registerEvents(server: McpServer, ctx: TenantContext): void {
  server.server.registerCapabilities({ extensions: { [EVENTS]: {} } });

  server.server.setRequestHandler("events/list", { params: z.object({}) }, () => ({
    resultType: "complete",
    events: EVENT_NAMES.map((name) => {
      const { title, description, payload } = EVENT_TYPES[name];
      return {
        name, title, description, delivery: ["poll", "webhook"],
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        payloadSchema: z.toJSONSchema(payload),
      };
    }),
  }));

  // The person and the company come from the token on every one of these requests, and index.ts
  // has just checked that the person is still in the company. So a removed member's next poll is
  // refused before it gets here.
  server.server.setRequestHandler("events/poll", { params: pollParams }, (params) =>
    answering("events/poll", async () => {
      const name = knownEvent(params.name);
      const cursor = bookmarkOf(params.cursor);
      const limit = Math.min(params.maxEvents ?? 50, 100);
      const { start, events } = await forTenant(ctx, async (db) => {
        const start = await startingPoint(db, ctx.orgId, name, cursor, params.maxAgeMs ?? undefined);
        // One more than we return, to know whether there are others.
        return { start, events: cursor ? await readEventsAfter(db, ctx.orgId, name, start.position, limit + 1) : [] };
      });
      const shown = events.slice(0, limit);
      return {
        resultType: "complete",
        events: shown.map(({ eventId, name, timestamp, data }) => ({ eventId, name, timestamp, data })),
        cursor: makeCursor(shown.at(-1)?.position ?? start.position),
        truncated: start.truncated,
        hasMore: events.length > limit,
        nextPollMs: POLL_EVERY_MS,
      };
    }));

  server.server.setRequestHandler("events/stream", { params: target }, ({ name }) => {
    knownEvent(name);
    throw problem(UNSUPPORTED, "Unsupported", { feature: "deliveryMode", value: "push" });
  });

  // Creates a subscription, or renews it: the app repeats this call before refreshBefore.
  server.server.setRequestHandler("events/subscribe", { params: subscribeParams }, (params, request) =>
    answering("events/subscribe", async () => {
      needScope(request, "events/subscribe");
      const name = knownEvent(params.name);
      const { mode, url, secret } = params.delivery;
      if (mode !== "webhook") throw problem(UNSUPPORTED, "Unsupported", { feature: "deliveryMode", value: mode.slice(0, 50) });
      const wrong = callbackProblem(url, env.BETTER_AUTH_URL) ?? secretProblem(secret);
      if (wrong) throw problem(ProtocolErrorCode.InvalidParams, wrong);
      const cursor = bookmarkOf(params.cursor);

      const state = userState(ctx);
      // The same limit as for write tools, because each call can make us send a web request.
      const place = await state.takeWritePlace();
      if (!place.allowed) throw problem(RESOURCE_EXHAUSTED, "Too many changes. Try again later.", { limit: "requests", retryAfterMs: place.retryAfterSeconds * 1000 });

      const id = await subscriptionId(ctx, name, url);
      const before = await state.checkSubscription(id, url);
      if (!before.exists && before.full) throw tooMany();
      if (!before.verified) {
        const reason = await verifyCallback(id, url, secret);
        if (reason) throw problem(CALLBACK_FAILED, "CallbackEndpointError", { reason });
      }

      const start = before.exists ? null : await forTenant(ctx, async (db) => {
        const from = await startingPoint(db, ctx.orgId, name, cursor, params.maxAgeMs ?? undefined);
        const missed = cursor ? await readEventsAfter(db, ctx.orgId, name, from.position, REPLAY_AT_MOST + 1) : [];
        if (missed.length <= REPLAY_AT_MOST) return { ...from, missed };
        // Too much to send again: start from now, and say so. The tools have the full picture.
        return { ...(await startingPoint(db, ctx.orgId, name, null, undefined)), truncated: true, missed: [] };
      });
      const expiresAt = Date.now() + Math.min(Math.max(params.ttlMs ?? DAY_MS, SHORTEST_MS), DAY_MS);
      const saved = await state.saveSubscription({ id, orgId: ctx.orgId, name, url, secret, expiresAt, startAt: start?.position ?? null });
      if (!saved) throw tooMany();
      // Events since the app's cursor go out like new ones.
      if (start && start.missed.length > 0) await queueDeliveries(ctx, await state.acceptEvents(start.missed, id));
      return {
        resultType: "complete", id, refreshBefore: new Date(expiresAt).toISOString(),
        cursor: makeCursor(await state.safePosition(id)), truncated: start?.truncated ?? false,
      };
    }));

  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, (params) =>
    answering("events/unsubscribe", async () => {
      const name = knownEvent(params.name);
      const removed = await userState(ctx).removeSubscription(await subscriptionId(ctx, name, params.delivery.url));
      if (!removed) throw problem(NOT_FOUND, "NotFound", { kind: "subscription" });
      return { resultType: "complete" };
    }));
}

// ------------------------------------------------------------------------ small parts

function knownEvent(name: string): EventName {
  const known = EVENT_NAMES.find((n) => n === name);
  if (!known) throw problem(NOT_FOUND, "NotFound", { kind: "event" });
  return known;
}

function bookmarkOf(cursor: string | null | undefined) {
  if (cursor == null) return null;
  const read = readCursor(cursor);
  if (!read) throw problem(ProtocolErrorCode.InvalidParams, "The cursor is not one this server gave out. Send null to start from now.");
  return read;
}

const tooMany = () => problem(RESOURCE_EXHAUSTED, "ResourceExhausted", { limit: "subscriptions", max: MAX_SUBSCRIPTIONS });

function secretProblem(secret: string): string | null {
  const wrong = "delivery.secret must be whsec_ followed by 24 to 64 bytes in base64";
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return wrong;
  try {
    const { length } = atob(secret.slice("whsec_".length));
    return length >= 24 && length <= 64 ? null : wrong;
  } catch {
    return wrong;
  }
}

// Always the same for the same person, company, event and address, so repeating a call finds the
// same subscription. It opens nothing: no method accepts it as input.
async function subscriptionId(ctx: TenantContext, name: EventName, url: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([ctx.orgId, ctx.userId, name, url])));
  return `sub_${Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// Lets our own errors through, and hides everything else behind a plain one the app may retry.
async function answering<T>(method: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    logProblem(`${method} failed`, error);
    throw problem(ProtocolErrorCode.InternalError, "The server could not answer just now. Try again in a few seconds.");
  }
}
