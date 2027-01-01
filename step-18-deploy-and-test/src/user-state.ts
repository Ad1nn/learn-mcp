import { DurableObject, env } from "cloudflare:workers";
import { logProblem } from "./observe";
import type { EventName, SalesEvent } from "./events";
import { tenantObjectName, toolError, type TenantContext, type ToolError } from "./tenant";

// A small private notebook for ONE person in ONE company: the order they are putting together,
// when they last called a write tool, and which events their apps subscribed to. The Worker keeps nothing between requests, so
// anything that must survive to the next tool call lives here.
//
// Every call for one name reaches the same object, and its code runs one piece at a time. Each
// method below reads and writes without waiting for anything in between, so two calls that
// arrive together can't both read the same old value. That is why nothing in this class talks
// to Neon: while it waited for an answer, other calls could slip in.

export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;
export const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const MAX_DRAFT_LINES = 20;
export const MAX_QUANTITY = 10_000;

export type Draft = {
  // Saved with the order in Neon, so one draft can never become two orders.
  id: string;
  // The email picks the customer when the order is saved, because names can repeat.
  customer: { name: string; email: string } | null;
  orderDate: string | null;
  items: { product: string; quantity: number }[];
  // True from the moment submit_draft starts until we know how it ended. If the answer from
  // Neon got lost, the order may exist, so the draft must not change under it.
  submitting: boolean;
  changedAt: number;
};
export type DraftChange = { customer?: { name: string; email: string }; orderDate?: string; items: { product: string; quantity: number }[] };
export type DraftResult = { ok: true; draft: Draft } | { ok: false; problem: string };

// ------------------------------------------------------------- event subscriptions

export const MAX_SUBSCRIPTIONS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
// After an app changes its secret, we sign with both for a while, so nothing on its way is refused.
const OLD_SECRET_MS = 10 * 60 * 1000;

// One app's wish to get one kind of event at one address (webhook delivery only: an app that
// polls needs nothing here). The secret signs what we send. It never leaves the server.
type Subscription = {
  id: string; orgId: string; name: EventName; url: string; secret: string; oldSecret: { value: string; until: number } | null; expiresAt: number;
  // Only events after this position are for this subscription...
  startAt: number;
  // ...and this is the last one it was given.
  lastPosition: number;
};
export type NewSubscription = Pick<Subscription, "id" | "orgId" | "name" | "url" | "secret" | "expiresAt"> & { startAt: number | null };
// One event on its way to one subscription. event is null once it arrived, or was given up. The
// messageId stays the same on every try, so the app can recognise a repeat.
type Delivery = { position: number; messageId: string; event: SalesEvent | null; at: number };

const subscriptionKey = (id: string) => `subscription:${id}`;
const deliveryKey = (id: string, eventId = "") => `delivery:${id}:${eventId}`;
const verifiedKey = (url: string) => `verified:${url}`;
const approvalKey = (id: string) => `approval:${id}`;

export class UserState extends DurableObject<Env> {
  // ---------------------------------------------------------------- rate limit

  // Takes one of the 20 places in the last 60 seconds, or says how long to wait. A refused call
  // takes no place, so trying again too early doesn't make the wait longer.
  takeWritePlace(): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const now = Date.now();
    const recent = this.#recentWrites(now);
    if (recent.length >= WRITE_LIMIT) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + WRITE_WINDOW_MS - now) / 1000)) };
    }
    this.ctx.storage.kv.put("writes", [...recent, now]);
    return { allowed: true };
  }

  // ---------------------------------------------------------------- approvals

  // True the first time an approval is used, false ever after (src/confirm.ts). It is remembered
  // until the approval is too old to be accepted anyway.
  async useApproval(id: string, expiresAt: number): Promise<boolean> {
    if (this.ctx.storage.kv.get(approvalKey(id)) !== undefined) return false;
    this.ctx.storage.kv.put(approvalKey(id), expiresAt);
    await this.#setAlarm();
    return true;
  }

  #recentWrites(now: number): number[] {
    return (this.ctx.storage.kv.get<number[]>("writes") ?? []).filter((time) => time > now - WRITE_WINDOW_MS);
  }

  // --------------------------------------------------------------------- draft

  getDraft(): Draft | null {
    return this.ctx.storage.kv.get<Draft>("draft") ?? null;
  }

  // Adds to the draft, and starts one if there is none. The names were checked by the caller.
  async addToDraft(change: DraftChange): Promise<DraftResult> {
    const old = this.getDraft();
    if (old?.submitting) return { ok: false, problem: STILL_SUBMITTING };
    const items = (old?.items ?? []).map((item) => ({ ...item }));
    for (const { product, quantity } of change.items) {
      const line = items.find((item) => item.product === product);
      if (line) line.quantity += quantity;
      else items.push({ product, quantity });
    }
    // Refuse the whole change, so a draft is never left half changed.
    if (items.length > MAX_DRAFT_LINES) return { ok: false, problem: `A draft can hold ${MAX_DRAFT_LINES} different products. Nothing was added.` };
    if (items.some((item) => item.quantity > MAX_QUANTITY)) {
      return { ok: false, problem: `One product can have at most ${MAX_QUANTITY} units on an order. Nothing was added.` };
    }
    const draft: Draft = {
      id: old?.id ?? crypto.randomUUID(),
      customer: change.customer ?? old?.customer ?? null,
      orderDate: change.orderDate ?? old?.orderDate ?? null,
      items,
      submitting: false,
      changedAt: Date.now(),
    };
    await this.#save(draft);
    return { ok: true, draft };
  }

  // Returns what was thrown away, or null if there was no draft.
  clearDraft(): Draft | null {
    const draft = this.getDraft();
    this.ctx.storage.kv.delete("draft");
    return draft;
  }

  // Step 1 of submitting: check the draft and lock it. Locking it again is fine: that is what
  // a retry does, and the draft's ID makes sure it can't be saved twice.
  // changedAt is the version the person agreed to. Locking doesn't change it.
  async startSubmit(changedAt: number | null): Promise<DraftResult> {
    const draft = this.getDraft();
    if (!draft) return { ok: false, problem: "There is no draft to submit. It may have been submitted already: check with list_orders. To start one, use add_to_draft." };
    if (!draft.customer) return { ok: false, problem: "The draft has no customer yet. Ask the user who it is for, and add the customer with add_to_draft." };
    if (draft.items.length === 0) return { ok: false, problem: "The draft has no products yet. Add them with add_to_draft." };
    if (draft.changedAt !== changedAt) return { ok: false, problem: "The draft was changed just now, so nothing was submitted. Show it with view_draft, and ask the user again." };
    const locked: Draft = { ...draft, submitting: true };
    await this.#save(locked);
    return { ok: true, draft: locked };
  }

  // Step 2, once we KNOW how it ended: "saved" removes the draft, "refused" opens it again.
  // The ID is compared, so a slow answer about an old draft can't touch a newer one.
  finishSubmit(draftId: string, outcome: "saved" | "refused"): void {
    const draft = this.getDraft();
    if (draft?.id !== draftId) return;
    if (outcome === "saved") this.ctx.storage.kv.delete("draft");
    else this.ctx.storage.kv.put("draft", { ...draft, submitting: false } satisfies Draft);
  }

  // Saves the draft and moves its clean-up to 24 hours from now.
  async #save(draft: Draft): Promise<void> {
    this.ctx.storage.kv.put("draft", draft);
    await this.#setAlarm();
  }

  // ------------------------------------------------------------- subscriptions

  // What events/subscribe must know before it asks the address to prove itself.
  checkSubscription(id: string, url: string): { exists: boolean; full: boolean; verified: boolean } {
    return {
      exists: this.#subscription(id) !== null,
      full: this.#subscriptions().length >= MAX_SUBSCRIPTIONS,
      verified: (this.ctx.storage.kv.get<number>(verifiedKey(url)) ?? 0) > Date.now(),
    };
  }

  // Creates or renews. The address has just proved itself, now or within the last day. False means
  // the person has too many already.
  async saveSubscription({ startAt, ...given }: NewSubscription): Promise<boolean> {
    const now = Date.now();
    const old = this.#subscription(given.id);
    if (!old && this.#subscriptions().length >= MAX_SUBSCRIPTIONS) return false;
    // It ran out in the last moment, between the check and now: the app must start again.
    if (!old && startAt === null) throw new Error("The subscription has just expired");
    if (!old) this.#forget(given.id);
    const rotated = old && old.secret !== given.secret ? { value: old.secret, until: now + OLD_SECRET_MS } : (old?.oldSecret ?? null);
    const subscription: Subscription = { ...given, oldSecret: rotated, startAt: old?.startAt ?? startAt!, lastPosition: old?.lastPosition ?? startAt! };
    this.ctx.storage.kv.put(subscriptionKey(given.id), subscription);
    if ((this.ctx.storage.kv.get<number>(verifiedKey(given.url)) ?? 0) <= now) this.ctx.storage.kv.put(verifiedKey(given.url), now + DAY_MS);
    await this.#setAlarm();
    return true;
  }

  removeSubscription(id: string): boolean {
    const existed = this.#subscription(id) !== null;
    this.#forget(id);
    return existed;
  }

  // Takes the events this person's apps subscribed to, and says which deliveries to queue. Being
  // told the same event twice gives the same delivery again, unless that one is finished. Events
  // of another company are never taken, whoever sends them here.
  acceptEvents(events: SalesEvent[], onlyId?: string): { subscriptionId: string; eventId: string }[] {
    const matches: { subscriptionId: string; eventId: string }[] = [];
    for (const subscription of this.#subscriptions()) {
      if (onlyId && subscription.id !== onlyId) continue;
      let { lastPosition } = subscription;
      for (const event of events) {
        if (event.orgId !== subscription.orgId || event.name !== subscription.name || event.position <= subscription.startAt) continue;
        const key = deliveryKey(subscription.id, event.eventId);
        const known = this.ctx.storage.kv.get<Delivery>(key);
        if (known && !known.event) continue;
        if (!known) {
          const messageId = `msg_event_${crypto.randomUUID().replaceAll("-", "")}`;
          this.ctx.storage.kv.put(key, { position: event.position, messageId, event, at: Date.now() } satisfies Delivery);
        }
        lastPosition = Math.max(lastPosition, event.position);
        matches.push({ subscriptionId: subscription.id, eventId: event.eventId });
      }
      if (lastPosition !== subscription.lastPosition) this.ctx.storage.kv.put(subscriptionKey(subscription.id), { ...subscription, lastPosition });
    }
    return matches;
  }

  // Everything needed to send one event, or null if there is nothing (more) to send.
  openDelivery(id: string, eventId: string): { subscriptionId: string; url: string; secrets: string[]; messageId: string; event: SalesEvent; cursorPosition: number } | null {
    const subscription = this.#subscription(id);
    const delivery = this.ctx.storage.kv.get<Delivery>(deliveryKey(id, eventId));
    if (!subscription || !delivery?.event) return null;
    // The app may continue from this event only if everything before it has been dealt with.
    const cursorPosition = Math.min(delivery.position, this.#beforeOldestWaiting(id));
    return {
      subscriptionId: id, url: subscription.url, secrets: this.#secretsOf(subscription), messageId: delivery.messageId, event: delivery.event,
      cursorPosition: cursorPosition === delivery.position - 1 ? delivery.position : cursorPosition,
    };
  }

  // It arrived, or we gave up on it. The entry stays for a day, so a late repeat is recognised.
  closeDelivery(id: string, eventId: string): void {
    const delivery = this.ctx.storage.kv.get<Delivery>(deliveryKey(id, eventId));
    if (delivery) this.ctx.storage.kv.put(deliveryKey(id, eventId), { ...delivery, event: null } satisfies Delivery);
  }

  // Up to where the app has everything: if it starts again from here, it misses nothing.
  safePosition(id: string): number {
    return Math.min(this.#subscription(id)?.lastPosition ?? 0, this.#beforeOldestWaiting(id));
  }

  // For someone who left the company. Returns what is needed to tell their apps.
  endAllSubscriptions(): { id: string; url: string; secrets: string[] }[] {
    const ended = this.#subscriptions().map((s) => ({ id: s.id, url: s.url, secrets: this.#secretsOf(s) }));
    for (const { id } of ended) this.#forget(id);
    for (const [key] of [...this.ctx.storage.kv.list({ prefix: verifiedKey("") })]) this.ctx.storage.kv.delete(key);
    return ended;
  }

  #subscription(id: string): Subscription | null {
    const found = this.ctx.storage.kv.get<Subscription>(subscriptionKey(id));
    return found && found.expiresAt > Date.now() ? found : null;
  }

  #subscriptions(): Subscription[] {
    return [...this.ctx.storage.kv.list<Subscription>({ prefix: subscriptionKey("") })].map(([, s]) => s).filter((s) => s.expiresAt > Date.now());
  }

  #secretsOf({ secret, oldSecret }: Subscription): string[] {
    return oldSecret && oldSecret.until > Date.now() ? [secret, oldSecret.value] : [secret];
  }

  #beforeOldestWaiting(id: string): number {
    const waiting = [...this.ctx.storage.kv.list<Delivery>({ prefix: deliveryKey(id) })].filter(([, d]) => d.event).map(([, d]) => d.position);
    return waiting.length > 0 ? Math.min(...waiting) - 1 : Number.MAX_SAFE_INTEGER;
  }

  #forget(id: string): void {
    for (const [key] of [...this.ctx.storage.kv.list({ prefix: deliveryKey(id) })]) this.ctx.storage.kv.delete(key);
    this.ctx.storage.kv.delete(subscriptionKey(id));
  }

  // The object has one alarm, and setting it again replaces the old time. So it is always set to
  // the first thing that will need cleaning up.
  async #setAlarm(): Promise<void> {
    const draft = this.getDraft();
    const times = this.#subscriptions().map((s) => s.expiresAt);
    if (draft) times.push(draft.changedAt + DRAFT_LIFETIME_MS);
    times.push(...[...this.ctx.storage.kv.list<number>({ prefix: approvalKey("") })].map(([, until]) => until));
    if (times.length > 0) await this.ctx.storage.setAlarm(Math.min(...times));
  }

  // ------------------------------------------------------------------ clean-up

  // Cloudflare wakes the object for this, also when nobody has called it for a day. An alarm can
  // run more than once, so it looks at the draft's age instead of trusting that it is time.
  override async alarm(): Promise<void> {
    const now = Date.now();
    const draft = this.getDraft();
    if (draft && draft.changedAt + DRAFT_LIFETIME_MS <= now) this.ctx.storage.kv.delete("draft");
    if (this.#recentWrites(now).length === 0) this.ctx.storage.kv.delete("writes");
    for (const [, { id, expiresAt }] of [...this.ctx.storage.kv.list<Subscription>({ prefix: subscriptionKey("") })]) if (expiresAt <= now) this.#forget(id);
    for (const [key, { at }] of [...this.ctx.storage.kv.list<Delivery>({ prefix: "delivery:" })]) if (at + DAY_MS <= now) this.ctx.storage.kv.delete(key);
    for (const [key, until] of [...this.ctx.storage.kv.list<number>({ prefix: verifiedKey("") })]) if (until <= now) this.ctx.storage.kv.delete(key);
    for (const [key, until] of [...this.ctx.storage.kv.list<number>({ prefix: approvalKey("") })]) if (until <= now) this.ctx.storage.kv.delete(key);
    await this.#setAlarm();
  }
}

const STILL_SUBMITTING =
  "This draft is being submitted, and the result isn't known yet, so it can't be changed. Call submit_draft again to finish it: " +
  "that is safe, because one draft can never be recorded as two orders.";

// ------------------------------------------------------------------ for the tools

// The signed-in person's own object. The name comes from the verified token (ctx), never from
// a tool's input: whoever chooses the name chooses whose notebook is opened.
export function userState(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  // The generated types know the binding but not its class, so we name the class here.
  const objects = env.USER_STATE as unknown as DurableObjectNamespace<UserState>;
  return objects.getByName(tenantObjectName(ctx));
}

// Every write goes through this: tools that ask first do it in askFirst (confirm.ts), the others in
// their first line. Returns the error to send back, or null to go ahead.
export async function refuseIfTooManyWrites(ctx: TenantContext): Promise<ToolError | null> {
  try {
    const place = await userState(ctx).takeWritePlace();
    if (place.allowed) return null;
    return toolError(
      `Rate limit reached: at most ${WRITE_LIMIT} changes per minute for each user. Nothing was saved by this call. Try again in ` +
      `${place.retryAfterSeconds} second(s). Trying sooner will not work, so tell the user about the wait.`,
    );
  } catch (error) {
    // If we can't count, we don't write: a limit that opens when it breaks is no limit.
    logProblem("The rate limit could not be checked", error);
    return toolError("The server could not check the rate limit just now, so nothing was saved. Try again in a few seconds.");
  }
}
