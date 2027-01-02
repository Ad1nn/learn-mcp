import { createExecutionContext, createMessageBatch, getQueueResult, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import { sign, type EventMessage } from "../src/event-delivery";
import { makeCursor, type SalesEvent } from "../src/events";
import worker from "../src/index";
import { createOrder } from "../src/orders";
import { tenantEnvelope } from "../src/tenant";
import { MAX_SUBSCRIPTIONS, userState } from "../src/user-state";
import { connectAgain, newSignedInUser, type SignedIn } from "./auth";
import { asOwner, makeEnterprise, RIVAL, seedCompany, SMALL } from "./db";
import { callTool, rawRpc, rpc, type RpcBody } from "./mcp";

// Events from the order that causes them to the app that receives them: real requests, real SQL
// and the real queue. Only the internet is played by this file: DNS, and the apps' addresses.

const QUEUE = "learn-mcp-step-19-dev-events";
const ORDER = "order.created";
const TARGET = "sales.threshold_reached";
const SECRET = `whsec_${btoa("a-secret-of-exactly-32-bytes-ok!")}`;

// -------------------------------------------------------------- the apps' side

type Received = { url: string; headers: Headers; raw: string; body: Record<string, unknown> & { data?: Record<string, unknown>; type?: string; eventId?: string; cursor?: string } };
let received: Received[] = [];
// How an address behaves. Without an entry it is a good receiver.
const behaviour = new Map<string, (r: Received) => Response | Promise<Response>>();
const PRIVATE_HOST = "inside.receiver.dev";

beforeEach(() => {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://cloudflare-dns.com/")) {
      const isPrivate = url.includes(PRIVATE_HOST);
      return Response.json({ Answer: url.includes("AAAA") ? [] : [{ type: 1, data: isPrivate ? "10.0.0.5" : "93.184.216.34" }] });
    }
    if (!new URL(url).hostname.endsWith("receiver.dev")) return real(input, init);
    const raw = String(init?.body);
    const request = { url, headers: new Headers(init?.headers), raw, body: JSON.parse(raw) as Received["body"] };
    expect(init?.redirect).toBe("manual");
    received.push(request);
    const special = behaviour.get(url);
    if (special) return special(request);
    return request.body.type === "verification" ? Response.json({ challenge: request.body.challenge }) : new Response(null, { status: 204 });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  behaviour.clear();
  received = [];
});

let next = 0;
const newUrl = (host = "hooks.receiver.dev") => `https://${host}/${next++}`;
const eventsAt = (url: string) => received.filter((r) => r.url === url && !r.body.type);
const arrived = (url: string, count: number) => expect.poll(() => eventsAt(url).length, { timeout: 60_000, interval: 300 }).toBe(count);

// ---------------------------------------------------------------- our side

let ann: SignedIn; // SMALL's sales.
let rival: SignedIn;
beforeAll(async () => {
  [ann, rival] = await Promise.all([newCompany("ann"), newCompany("rival", RIVAL)]);
}, 240_000);
// The limit of 20 writes a minute has its own tests (drafts.test.ts). On a fast computer, this file's
// writes all fall in one minute and would run into it.
beforeEach(async () => {
  for (const who of [ann, rival]) await runInDurableObject(userState(who), (_object, { storage }) => storage.kv.delete("writes"));
});

async function newCompany(label: string, sales = SMALL): Promise<SignedIn> {
  const who = await newSignedInUser(label);
  await asOwner((db) => seedCompany(db, who.orgId, sales));
  return who;
}
async function newColleague(boss: SignedIn): Promise<SignedIn> {
  const person = await newSignedInUser("colleague");
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), boss.orgId, person.userId, new Date().toISOString()).run();
  return { ...person, orgId: boss.orgId, database: boss.database, token: await connectAgain(person, boss.orgId) };
}

const ask = (who: SignedIn, method: string, name: string, more: object = {}): Promise<RpcBody> => rpc(who.token, `events/${method}`, { name, arguments: {}, ...more }, name);
type Poll = { events: Omit<SalesEvent, "position" | "orgId">[]; cursor: string; truncated: boolean; hasMore: boolean; nextPollMs: number };
const poll = async (who: SignedIn, name: string, cursor: string | null, more: object = {}): Promise<Poll> => {
  const { result, error } = await ask(who, "poll", name, { cursor, ...more });
  expect(error).toBeUndefined();
  return result as Poll;
};
const now = async (who: SignedIn, name = ORDER) => (await poll(who, name, null)).cursor;
type Subscribed = { id: string; refreshBefore: string; cursor: string; truncated: boolean };
const subscribe = async (who: SignedIn, url: string, name = ORDER, more: object = {}): Promise<Subscribed> => {
  const { result, error } = await ask(who, "subscribe", name, { delivery: { mode: "webhook", url, secret: SECRET }, ...more });
  expect(error).toBeUndefined();
  return result as Subscribed;
};
const buy = async (who: SignedIn, quantity = 1, more: object = {}) => {
  const customer = who === rival ? "Zara" : "Ann";
  const result = await callTool(who.token, "create_order", { customer, items: [{ product: "Apple", quantity }], ...more });
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as { orderNumber: string; orderDate: string; total: number };
};
const setTarget = async (who: SignedIn, monthlySalesTarget: number | null) =>
  expect((await callTool(who.token, "update_company_playbook", { monthlySalesTarget })).isError).toBeFalsy();
const outbox = (who: SignedIn) =>
  forTenant(who, async (db) => (await db.query<{ id: string; name: string; published: boolean }>(
    "SELECT event_id AS id, name, published_at IS NOT NULL AS published FROM sales_events WHERE org_id = $1 ORDER BY position", [who.orgId])).rows);
const today = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10); // Karachi

// Hands messages to queue() ourselves, to decide what arrives and how often.
async function deliver(messages: EventMessage[], queue = QUEUE, attempts = 1): Promise<{ acked: number; retried: number }> {
  const batch = createMessageBatch(queue, messages.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts, body })));
  await worker.queue(batch);
  const result = await getQueueResult(batch, createExecutionContext());
  return { acked: result.explicitAcks.length, retried: result.retryMessages.length };
}

describe("what an app is told", () => {
  it("the server offers events, and describes both", async () => {
    const { capabilities } = (await rpc(ann.token, "server/discover")).result as { capabilities: { extensions: object } };
    expect(capabilities.extensions).toHaveProperty(["io.modelcontextprotocol/events"], {});
    const { events } = (await rpc(ann.token, "events/list")).result as { events: { name: string; delivery: string[]; payloadSchema: { properties: object } }[] };
    expect(events.map((e) => [e.name, e.delivery])).toEqual([[ORDER, ["poll", "webhook"]], [TARGET, ["poll", "webhook"]]]);
    expect(Object.keys(events[0]!.payloadSchema.properties)).toEqual(["orderNumber", "orderDate", "customer", "total", "currency"]);
  });

  it("the right error for an unknown event, a filter, push, and a made-up cursor", async () => {
    expect((await ask(ann, "poll", "order.deleted")).error).toMatchObject({ code: -32023, data: { kind: "event" } });
    expect((await ask(ann, "poll", ORDER, { arguments: { orgId: rival.orgId } })).error?.code).toBe(-32602);
    expect((await ask(ann, "stream", ORDER)).error).toMatchObject({ code: -32026, data: { feature: "deliveryMode", value: "push" } });
    expect((await ask(ann, "poll", ORDER, { cursor: "nonsense" })).error?.code).toBe(-32602);
  });
});

describe("saving events", () => {
  it("create_order leaves one small event, with no personal data beyond the name", async () => {
    const cursor = await now(ann);
    const { orderNumber } = await buy(ann, 2);
    const { events } = await poll(ann, ORDER, cursor);
    expect(events).toEqual([{
      eventId: expect.stringMatching(/^[0-9a-f-]{36}$/), name: ORDER, timestamp: expect.stringMatching(/Z$/),
      data: { orderNumber, orderDate: today(), customer: "Ann", total: 24, currency: "PKR" },
    }]);
  });

  it("a submitted draft fires once, also when it is submitted twice", async () => {
    const cursor = await now(ann);
    await callTool(ann.token, "add_to_draft", { customer: "Ben", items: [{ product: "Milk", quantity: 1 }] });
    expect((await callTool(ann.token, "submit_draft", {})).isError).toBeFalsy();
    await callTool(ann.token, "submit_draft", {});
    expect((await poll(ann, ORDER, cursor)).events.map((e) => e.data.customer)).toEqual(["Ben"]);
  });

  it("an order that is rolled back leaves no event", async () => {
    // IDs only: an earlier event may be marked as published in the meantime.
    const ids = async () => (await outbox(ann)).map((e) => e.id);
    const before = await ids();
    await expect(forTenant(ann, async (db) => {
      await createOrder(db, ann, { customer: "Ann", items: [{ product: "Apple", quantity: 1 }] });
      throw new Error("the connection broke");
    }, "write")).rejects.toThrow("broke");
    expect((await callTool(ann.token, "create_order", { customer: "Nobody", items: [{ product: "Apple", quantity: 1 }] })).isError).toBe(true);
    expect(await ids()).toEqual(before);
  });

  it("orders saved at the same moment get different positions, and a poll misses none", async () => {
    const cursor = await now(ann);
    const orders = await Promise.all([buy(ann), buy(ann), buy(ann)]);
    const { events } = await poll(ann, ORDER, cursor);
    expect(events.map((e) => e.data.orderNumber).sort()).toEqual(orders.map((o) => o.orderNumber).sort());
  });
});

describe("the monthly target", () => {
  it("is announced once when it is reached, and again only for a new target", async () => {
    const who = await newCompany("target");
    const cursor = await now(who, TARGET);
    const reached = async () => (await poll(who, TARGET, cursor)).events.map((e) => e.data);
    await buy(who, 5); // 60, and no target is set.
    expect(await reached()).toEqual([]);
    await setTarget(who, 100);
    await buy(who, 3); // 96
    expect(await reached()).toEqual([]);
    await buy(who, 1); // 108
    const first = { month: today().slice(0, 7), total: 108, threshold: 100, currency: "PKR" };
    expect(await reached()).toEqual([first]);
    await buy(who, 5); // 168: still over it, and no news.
    expect(await reached()).toEqual([first]);
    await setTarget(who, 200);
    await buy(who, 5); // 228
    expect(await reached()).toEqual([first, { ...first, total: 228, threshold: 200 }]);
  });

  it("counts imported orders of this month, but old months and single imported orders are no news", async () => {
    const who = await newCompany("importer");
    await setTarget(who, 100);
    const [orders, targets] = [await now(who), await now(who, TARGET)];
    const csv = `order_date,customer,product,quantity,unit_price\n2025-03-01,Ann,Apple,100,50\n${today()},Ann,Apple,10,50`;
    expect((await callTool(who.token, "bulk_import_orders", { csv })).isError).toBeFalsy();
    await expect.poll(async () => (await poll(who, TARGET, targets)).events.map((e) => e.data), { timeout: 60_000, interval: 1_500 })
      .toEqual([{ month: today().slice(0, 7), total: 500, threshold: 100, currency: "PKR" }]);
    expect((await poll(who, ORDER, orders)).events).toEqual([]);
  });
});

describe("poll", () => {
  it("goes on from the cursor in order, page by page, and gives the same event the same ID", async () => {
    const start = await now(ann);
    const numbers = [];
    for (let i = 0; i < 3; i++) numbers.push((await buy(ann)).orderNumber);
    const one = await poll(ann, ORDER, start, { maxEvents: 2 });
    expect([one.events.length, one.hasMore, one.truncated]).toEqual([2, true, false]);
    const two = await poll(ann, ORDER, one.cursor, { maxEvents: 2 });
    expect([...one.events, ...two.events].map((e) => e.data.orderNumber)).toEqual(numbers);
    expect(two.hasMore).toBe(false);
    expect((await poll(ann, ORDER, two.cursor)).events).toEqual([]);
    expect((await poll(ann, ORDER, start, { maxEvents: 2 })).events).toEqual(one.events);
  });

  it("says so when events were skipped", async () => {
    const start = await now(ann);
    await buy(ann);
    const old = await poll(ann, ORDER, makeCursor(0, Date.now() - 91 * 86_400_000));
    expect([old.events, old.truncated]).toEqual([[], true]);
    const short = await poll(ann, ORDER, start, { maxAgeMs: 0 });
    expect([short.events, short.truncated]).toEqual([[], true]);
    // A cursor from the future must not hide the next event.
    const ahead = await poll(ann, ORDER, makeCursor(2_000_000));
    const { orderNumber } = await buy(ann);
    expect((await poll(ann, ORDER, ahead.cursor)).events.map((e) => e.data.orderNumber)).toEqual([orderNumber]);
  });
});

describe("webhook", () => {
  it("proves the address first, then sends each event signed", async () => {
    const who = await newCompany("hook");
    const url = newUrl();
    const { id, refreshBefore, truncated } = await subscribe(who, url);
    expect(received.map((r) => r.body.type)).toEqual(["verification"]);
    expect(truncated).toBe(false);
    expect(Date.parse(refreshBefore) - Date.now()).toBeLessThanOrEqual(86_400_000);
    const { orderNumber } = await buy(who);
    await arrived(url, 1);
    const { headers, raw, body } = eventsAt(url)[0]!;
    expect(Object.keys(body).sort()).toEqual(["cursor", "data", "eventId", "name", "timestamp"]);
    expect(body.data).toMatchObject({ orderNumber, customer: "Ann" });
    expect(headers.get("X-MCP-Subscription-Id")).toBe(id);
    expect(headers.get("webhook-signature")).toBe(await sign(SECRET, `${headers.get("webhook-id")}.${headers.get("webhook-timestamp")}.${raw}`));
    // Its cursor is good for polling on from here.
    expect((await poll(who, ORDER, body.cursor!)).events).toEqual([]);
  });

  it("knows the signature of the Standard Webhooks documentation", async () => {
    expect(await sign("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", 'msg_p5jXN8AQM9LWM0D4loKWxJek.1614265330.{"test": 2432232314}'))
      .toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("ignores a duplicate message: the event is sent once", async () => {
    const who = await newCompany("twice");
    const url = newUrl();
    const { id } = await subscribe(who, url);
    await buy(who);
    await arrived(url, 1);
    const [event] = await outbox(who);
    const again: EventMessage = { kind: "deliver", tenant: tenantEnvelope(who), subscriptionId: id, eventId: event!.id };
    expect(await deliver([again, again, { kind: "publish", tenant: tenantEnvelope(who) }])).toEqual({ acked: 3, retried: 0 });
    // Even if the outbox forgot that it was published.
    await asOwner((db) => db.query("UPDATE sales_events SET published_at = NULL WHERE org_id = $1", [who.orgId]));
    await deliver([{ kind: "publish", tenant: tenantEnvelope(who) }]);
    expect(eventsAt(url)).toHaveLength(1);
  });

  it("tries again after a failure with the same message ID, and gives up in the end", async () => {
    const who = await newCompany("broken");
    const url = newUrl();
    const { id } = await subscribe(who, url);
    behaviour.set(url, () => new Response("our secret page", { status: 500 }));
    await buy(who);
    await arrived(url, 1);
    const [event] = await outbox(who);
    const message: EventMessage = { kind: "deliver", tenant: tenantEnvelope(who), subscriptionId: id, eventId: event!.id };
    expect(await deliver([message])).toEqual({ acked: 0, retried: 1 });
    const ids = eventsAt(url).map((r) => r.headers.get("webhook-id"));
    expect(new Set(ids).size).toBe(1);
    // While it waits, the safe cursor stays before it, so an app that starts again misses nothing.
    expect((await poll(who, ORDER, (await subscribe(who, url)).cursor)).events).toHaveLength(1);
    expect(await deliver([message], `${QUEUE}-dlq`)).toEqual({ acked: 1, retried: 0 });
    expect((await poll(who, ORDER, (await subscribe(who, url)).cursor)).events).toEqual([]);
    const tries = eventsAt(url).length;
    expect(await deliver([message])).toEqual({ acked: 1, retried: 0 });
    expect(eventsAt(url)).toHaveLength(tries);
  });

  it("410 means: not this one, and no other try", async () => {
    const who = await newCompany("gone");
    const url = newUrl();
    const { id } = await subscribe(who, url);
    behaviour.set(url, () => new Response(null, { status: 410 }));
    await buy(who);
    await arrived(url, 1);
    const [event] = await outbox(who);
    expect(await deliver([{ kind: "deliver", tenant: tenantEnvelope(who), subscriptionId: id, eventId: event!.id }])).toEqual({ acked: 1, retried: 0 });
    expect(eventsAt(url)).toHaveLength(1);
  });

  it("an app that never answers doesn't hold up create_order", async () => {
    const who = await newCompany("slow");
    const url = newUrl();
    await subscribe(who, url);
    let release = () => {};
    const stuck = new Promise<Response>((resolve) => { release = () => resolve(new Response(null, { status: 204 })); });
    behaviour.set(url, () => stuck);
    // Both orders come back although the app is still thinking about the first event.
    await buy(who);
    await arrived(url, 1);
    await buy(who);
    release();
    await arrived(url, 2);
  });

  it("changing the secret signs with both for a while", async () => {
    const who = await newCompany("rotate");
    const url = newUrl();
    const first = await subscribe(who, url);
    const secret = `whsec_${btoa("another-secret-of-about-32-bytes")}`;
    const { result } = await ask(who, "subscribe", ORDER, { delivery: { mode: "webhook", url, secret } });
    expect((result as Subscribed).id).toBe(first.id);
    await buy(who);
    await arrived(url, 1);
    const { headers, raw } = eventsAt(url)[0]!;
    const text = `${headers.get("webhook-id")}.${headers.get("webhook-timestamp")}.${raw}`;
    expect(headers.get("webhook-signature")).toBe(`${await sign(secret, text)} ${await sign(SECRET, text)}`);
  });

  it("sends what was missed to an app that comes back with its cursor", async () => {
    const who = await newCompany("back");
    const url = newUrl();
    const { cursor } = await subscribe(who, url);
    expect((await ask(who, "unsubscribe", ORDER, { delivery: { url } })).error).toBeUndefined();
    const { orderNumber } = await buy(who);
    await expect.poll(async () => (await outbox(who)).every((e) => e.published), { timeout: 30_000 }).toBe(true);
    expect(eventsAt(url)).toEqual([]);
    await subscribe(who, url, ORDER, { cursor });
    await arrived(url, 1);
    expect(eventsAt(url)[0]!.body.data).toMatchObject({ orderNumber });
    // The address proved itself a moment ago, so it isn't asked again.
    expect(received.filter((r) => r.body.type === "verification")).toHaveLength(1);
  });

  it("unsubscribing something that isn't there is an error", async () => {
    expect((await ask(ann, "unsubscribe", ORDER, { delivery: { url: newUrl() } })).error).toMatchObject({ code: -32023, data: { kind: "subscription" } });
  });
});

describe("subscriptions that are refused", () => {
  const refused = async (url: string, secret = SECRET, mode = "webhook") =>
    (await ask(ann, "subscribe", ORDER, { delivery: { mode, url, secret } })).error as RpcBody["error"] & { data?: object };

  it("a bad address or secret, before anything is sent", async () => {
    for (const url of ["http://hooks.receiver.dev/x", "https://127.0.0.1/x", "https://localhost/x"]) expect((await refused(url))?.code, url).toBe(-32602);
    for (const secret of ["", "whsec_short", "sk_live_abc", `whsec_${btoa("x".repeat(65))}`]) expect((await refused(newUrl(), secret))?.code, secret).toBe(-32602);
    expect(await refused(newUrl(), SECRET, "carrier-pigeon")).toMatchObject({ code: -32026 });
    expect(received).toEqual([]);
  });

  it("a name that leads into a private network: nothing is sent there", async () => {
    expect(await refused(newUrl(PRIVATE_HOST))).toMatchObject({ code: -32027, data: { reason: "connection_refused" } });
    expect(received).toEqual([]);
  });

  it("an address that doesn't repeat the challenge, or redirects", async () => {
    const answers: [() => Response, string][] = [
      [() => Response.json({ challenge: "something else" }), "challenge_failed"], [() => new Response("<html>"), "challenge_failed"],
      [() => new Response(null, { status: 302, headers: { Location: "https://10.0.0.5/" } }), "http_4xx"], [() => new Response("secret", { status: 503 }), "http_5xx"],
    ];
    for (const [answer, reason] of answers) {
      const url = newUrl();
      behaviour.set(url, answer);
      const error = await refused(url);
      expect(error).toMatchObject({ code: -32027, data: { reason } });
      expect(JSON.stringify(error)).not.toContain("secret");
      expect(received.filter((r) => r.url === url)).toHaveLength(1);
    }
  });

  it("more than ten for one person", async () => {
    const who = await newSignedInUser("many");
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) await subscribe(who, newUrl());
    const eleventh = await ask(who, "subscribe", ORDER, { delivery: { mode: "webhook", url: newUrl(), secret: SECRET } });
    expect(eleventh.error).toMatchObject({ code: -32025, data: { limit: "subscriptions", max: MAX_SUBSCRIPTIONS } });
    expect(received).toHaveLength(MAX_SUBSCRIPTIONS);
  });
});

describe("companies stay apart", () => {
  it("each company's order reaches its own subscribers only, on both ways and in the tool", async () => {
    const mega = await newSignedInUser("mega");
    await makeEnterprise(mega);
    await asOwner((db) => seedCompany(db, mega.orgId, SMALL), mega.database);
    const all = [ann, rival, mega];
    const urls = all.map(() => newUrl());
    const cursors = await Promise.all(all.map((who) => now(who)));
    for (const [i, who] of all.entries()) await subscribe(who, urls[i]!);
    const orders = [];
    for (const who of all) orders.push((await buy(who, 7)).orderNumber);
    for (const [i, who] of all.entries()) {
      await arrived(urls[i]!, 1);
      const customer = who === rival ? "Zara" : "Ann";
      expect(eventsAt(urls[i]!)[0]!.body.data).toMatchObject({ orderNumber: orders[i], customer });
      expect((await poll(who, ORDER, cursors[i]!)).events.map((e) => e.data.orderNumber)).toEqual([orders[i]]);
      const { events } = (await callTool(who.token, "list_recent_events", { name: ORDER, limit: 1 })).structuredContent as { events: Poll["events"] };
      expect(events.map((e) => e.data.orderNumber)).toEqual([orders[i]]);
    }
    // Whose cursor it is makes no difference: a company's own events are all it opens.
    expect(JSON.stringify(await poll(rival, ORDER, makeCursor(0)))).not.toMatch(/"Ann"|"Ben"/);
  });

  it("a mixed-up message or event is not delivered", async () => {
    const url = newUrl();
    const { id } = await subscribe(rival, url);
    await buy(ann);
    const annsEvent = (await outbox(ann)).at(-1)!;
    // Ann's event, aimed at the rival's subscription, under either company's name.
    for (const who of [ann, rival]) {
      expect(await deliver([{ kind: "deliver", tenant: tenantEnvelope(who), subscriptionId: id, eventId: annsEvent.id }])).toEqual({ acked: 1, retried: 0 });
    }
    // Planted bug: the publisher hands Ann's event to the rival's object.
    const event: SalesEvent = { eventId: annsEvent.id, name: ORDER, timestamp: new Date().toISOString(), data: { customer: "Ann" }, position: 1_000_000, orgId: ann.orgId };
    expect(await userState(rival).acceptEvents([event])).toEqual([]);
    // The check is about the company, and not something that refuses everything.
    expect(await userState(rival).acceptEvents([{ ...event, orgId: rival.orgId }], id)).toHaveLength(1);
    expect(eventsAt(url)).toEqual([]);
  });

  it("nobody can end or see someone else's subscription", async () => {
    const colleague = await newColleague(ann);
    const url = newUrl();
    const mine = await subscribe(ann, url);
    for (const other of [rival, colleague]) expect((await ask(other, "unsubscribe", ORDER, { delivery: { url } })).error?.code).toBe(-32023);
    expect((await subscribe(colleague, url)).id).not.toBe(mine.id);
  });
});

describe("someone who leaves the company", () => {
  it("gets no event that was already on its way, and their app is told", async () => {
    const boss = await newCompany("boss");
    const leaver = await newColleague(boss);
    const url = newUrl();
    const { id } = await subscribe(leaver, url);
    // An event is waiting for them when they are removed.
    const event: SalesEvent = { eventId: crypto.randomUUID(), name: ORDER, timestamp: new Date().toISOString(), data: {}, position: 1_000, orgId: boss.orgId };
    expect(await userState(leaver).acceptEvents([event])).toHaveLength(1);
    expect((await callTool(boss.token, "remove_member", { email: leaver.email })).isError).toBeFalsy();
    await deliver([{ kind: "deliver", tenant: tenantEnvelope(leaver), subscriptionId: id, eventId: event.eventId }]);
    await buy(boss);
    await expect.poll(async () => (await outbox(boss)).every((e) => e.published), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => received.filter((r) => r.url === url && r.body.type === "terminated").length, { timeout: 30_000 }).toBe(1);
    expect(eventsAt(url)).toEqual([]);
    expect((await rawRpc(leaver.token, "events/poll", { name: ORDER, arguments: {}, cursor: null }, ORDER)).status).toBe(403);
    expect((await rawRpc(leaver.token, "events/subscribe", { name: ORDER, delivery: { mode: "webhook", url, secret: SECRET } }, ORDER)).status).toBe(403);
  });
});

describe("when the queue could not be reached", () => {
  it("the order is still saved, and the hourly check sends the event", async () => {
    const who = await newCompany("lost");
    const url = newUrl();
    await subscribe(who, url);
    // The order without the bell: what is left when the message was lost.
    await forTenant(who, (db) => createOrder(db, who, { customer: "Ann", items: [{ product: "Apple", quantity: 1 }] }), "write");
    expect((await outbox(who)).map((e) => e.published)).toEqual([false]);
    await worker.scheduled();
    await arrived(url, 1);
    await expect.poll(async () => (await outbox(who)).map((e) => e.published), { timeout: 30_000 }).toEqual([true]);
  });
});

describe("list_recent_events and the example flow", () => {
  it("shows the newest first, by kind, and nothing for a new company", async () => {
    const who = await newCompany("fresh");
    const list = async (args: object = {}) => ((await callTool(who.token, "list_recent_events", { ...args })).structuredContent as { events: Poll["events"] }).events;
    expect(await list()).toEqual([]);
    await setTarget(who, 10);
    const [first, second] = [await buy(who), await buy(who)];
    expect((await list()).map((e) => e.name)).toEqual([ORDER, TARGET, ORDER]);
    expect((await list({ name: ORDER })).map((e) => e.data.orderNumber)).toEqual([second.orderNumber, first.orderNumber]);
    expect(await list({ limit: 1 })).toHaveLength(1);
  });

  it("the target event leads to a report task and to the chart, with nothing but its own month", async () => {
    const who = await newCompany("flow");
    const cursor = await now(who, TARGET);
    await setTarget(who, 50);
    await buy(who, 5);
    const { month, total } = (await poll(who, TARGET, cursor)).events[0]!.data as { month: string; total: number };
    const app = { extensions: { "io.modelcontextprotocol/tasks": {} } };
    const call = { name: "generate_sales_report", arguments: { from: month, to: month } };
    const { taskId } = (await rpc(who.token, "tools/call", call, call.name, app)).result as { taskId: string };
    type Task = { status: string; result?: { structuredContent: { report: { total: { revenue: number } } } } };
    const task = async () => (await rpc(who.token, "tasks/get", { taskId }, taskId, app)).result as Task;
    await expect.poll(async () => (await task()).status, { timeout: 120_000, interval: 1_500 }).toBe("completed");
    expect((await task()).result!.structuredContent.report.total.revenue).toBe(total);
    const chart = await callTool(who.token, "show_dashboard", { parts: [{ type: "chart", by: "product" }], from: `${month}-01` });
    expect(chart.structuredContent).toMatchObject({ total: { revenue: total }, parts: [{ rows: [{ label: "Apple" }] }] });
  });
});
