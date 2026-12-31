import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DRAFT_LIFETIME_MS, MAX_QUANTITY, userState, WRITE_LIMIT, WRITE_WINDOW_MS, type Draft, type DraftResult } from "../src/user-state";

// The UserState object on its own: no sign-in and no Neon, so these run in seconds. Every test
// uses its own person, because two tests with the same person would share one object.

const someone = (orgId = "acme") => ({ orgId, userId: crypto.randomUUID() });
const apples = (quantity: number) => ({ items: [{ product: "Apple", quantity }] });
const ANN = { name: "Ann", email: "ann@example.test" };
const draftOf = (result: DraftResult): Draft => {
  if (!result.ok) throw new Error(result.problem);
  return result.draft;
};

describe("one object per person per company", () => {
  it("the same user ID in two companies never shares an object", async () => {
    const atAcme = someone("acme");
    const atMega = { ...atAcme, orgId: "mega" };
    await userState(atAcme).addToDraft(apples(3));
    expect(await userState(atMega).getDraft()).toBeNull();
    await userState(atMega).clearDraft();
    expect((await userState(atAcme).getDraft())?.items).toEqual([{ product: "Apple", quantity: 3 }]);
    for (let i = 0; i < WRITE_LIMIT; i++) await userState(atAcme).takeWritePlace();
    expect((await userState(atAcme).takeWritePlace()).allowed).toBe(false);
    expect((await userState(atMega).takeWritePlace()).allowed).toBe(true);
  });

  it("two people in one company don't share one either", async () => {
    const [ann, ben] = [someone(), someone()];
    await userState(ann).addToDraft(apples(1));
    expect(await userState(ben).getDraft()).toBeNull();
  });
});

describe("the rate limit", () => {
  it("lets exactly 20 of 50 simultaneous calls through", async () => {
    const who = someone();
    // Each call gets its own stub, as calls from different copies of the Worker would.
    const places = await Promise.all(Array.from({ length: 50 }, () => userState(who).takeWritePlace()));
    expect(places.filter((p) => p.allowed)).toHaveLength(WRITE_LIMIT);
  });

  it("says when to come back, and a refused call doesn't make the wait longer", async () => {
    const state = userState(someone());
    const now = Date.now();
    // 20 calls, the oldest 50 seconds ago: its place comes free in 10 seconds.
    const times = Array.from({ length: WRITE_LIMIT }, (_, i) => now - 50_000 + i);
    await runInDurableObject(state, (_object, { storage }) => storage.kv.put("writes", times));
    for (let i = 0; i < 3; i++) {
      const place = await state.takeWritePlace();
      if (place.allowed) throw new Error("should have been refused");
      expect(place.retryAfterSeconds).toBeGreaterThanOrEqual(8);
      expect(place.retryAfterSeconds).toBeLessThanOrEqual(10);
    }
    expect(await runInDurableObject(state, (_object, { storage }) => storage.kv.get("writes"))).toEqual(times);
  });

  it("frees a place once the oldest call is a minute old", async () => {
    const state = userState(someone());
    const now = Date.now();
    const times = [now - WRITE_WINDOW_MS - 1, ...Array.from({ length: WRITE_LIMIT - 1 }, () => now - 1000)];
    await runInDurableObject(state, (_object, { storage }) => storage.kv.put("writes", times));
    expect((await state.takeWritePlace()).allowed).toBe(true);
    expect((await state.takeWritePlace()).allowed).toBe(false);
  });
});

describe("the draft", () => {
  it("adds up one product's quantities and keeps the same ID", async () => {
    const state = userState(someone());
    const first = draftOf(await state.addToDraft({ customer: ANN, ...apples(3) }));
    const second = draftOf(await state.addToDraft({ items: [{ product: "Milk", quantity: 1 }, { product: "Apple", quantity: 2 }] }));
    expect(second).toMatchObject({ id: first.id, customer: ANN, items: [{ product: "Apple", quantity: 5 }, { product: "Milk", quantity: 1 }] });
  });

  it("loses nothing when many additions arrive at once", async () => {
    const who = someone();
    await Promise.all(Array.from({ length: 30 }, () => userState(who).addToDraft(apples(1))));
    expect((await userState(who).getDraft())?.items).toEqual([{ product: "Apple", quantity: 30 }]);
  });

  it("refuses a change that is too big as a whole", async () => {
    const state = userState(someone());
    await state.addToDraft(apples(MAX_QUANTITY));
    expect((await state.addToDraft({ items: [{ product: "Milk", quantity: 1 }, { product: "Apple", quantity: 1 }] })).ok).toBe(false);
    const many = Array.from({ length: 20 }, (_, i) => ({ product: `P${i}`, quantity: 1 }));
    expect((await state.addToDraft({ items: many })).ok).toBe(false);
    expect((await state.getDraft())?.items).toEqual([{ product: "Apple", quantity: MAX_QUANTITY }]);
  });

  it("can't be submitted empty, without a customer or without products", async () => {
    const state = userState(someone());
    expect(await state.startSubmit((await state.getDraft())?.changedAt ?? null)).toMatchObject({ ok: false, problem: expect.stringContaining("no draft") });
    await state.addToDraft(apples(1));
    expect(await state.startSubmit((await state.getDraft())?.changedAt ?? null)).toMatchObject({ ok: false, problem: expect.stringContaining("no customer") });
    await state.clearDraft();
    await state.addToDraft({ customer: ANN, items: [] });
    expect(await state.startSubmit((await state.getDraft())?.changedAt ?? null)).toMatchObject({ ok: false, problem: expect.stringContaining("no products") });
  });

  it("is locked while the result of a submit is unknown, and opens again when the order was refused", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: ANN, ...apples(1) });
    const { id } = draftOf(await state.startSubmit((await state.getDraft())?.changedAt ?? null));
    expect((await state.addToDraft(apples(1))).ok).toBe(false);
    expect(draftOf(await state.startSubmit((await state.getDraft())?.changedAt ?? null)).id).toBe(id); // a retry sends the same ID
    await state.finishSubmit(id, "refused");
    expect((await state.addToDraft(apples(1))).ok).toBe(true);
  });

  it("a late answer about an old draft doesn't touch the new one", async () => {
    const state = userState(someone());
    await state.addToDraft({ customer: ANN, ...apples(1) });
    const { id } = draftOf(await state.startSubmit((await state.getDraft())?.changedAt ?? null));
    await state.clearDraft();
    await state.addToDraft(apples(7));
    await state.finishSubmit(id, "saved");
    expect((await state.getDraft())?.items).toEqual([{ product: "Apple", quantity: 7 }]);
  });
});

describe("event subscriptions", () => {
  const HOUR = 3_600_000;
  const wish = (orgId = "acme") => ({
    id: "sub_1", orgId, name: "order.created" as const, url: "https://hooks.receiver.dev/a", secret: "whsec_x", expiresAt: Date.now() + HOUR, startAt: 5 as number | null,
  });
  const event = (position: number) => ({ eventId: `e${position}`, name: "order.created" as const, timestamp: "2026-12-29T00:00:00.000Z", data: {}, position, orgId: "acme" });

  it("takes only events after its start, and the safe cursor waits for the oldest open one", async () => {
    const state = userState(someone());
    await state.saveSubscription(wish());
    expect((await state.acceptEvents([event(5), event(6), event(7)])).map((m) => m.eventId)).toEqual(["e6", "e7"]);
    expect(await state.safePosition("sub_1")).toBe(5);
    // Event 7 may not promise that 6 has arrived.
    expect((await state.openDelivery("sub_1", "e7"))?.cursorPosition).toBe(5);
    await state.closeDelivery("sub_1", "e7");
    expect(await state.safePosition("sub_1")).toBe(5);
    expect((await state.openDelivery("sub_1", "e6"))?.cursorPosition).toBe(6);
    await state.closeDelivery("sub_1", "e6");
    expect(await state.safePosition("sub_1")).toBe(7);
    expect(await state.openDelivery("sub_1", "e6")).toBeNull();
    expect(await state.acceptEvents([event(6), event(7)])).toEqual([]);
  });

  it("the alarm clears an expired subscription and leaves the draft alone", async () => {
    const state = userState(someone());
    await state.addToDraft(apples(1));
    await state.saveSubscription(wish());
    await state.acceptEvents([event(6)]);
    const alarm = () => runInDurableObject(state, (_object, { storage }) => storage.getAlarm());
    expect(await alarm()).toBeLessThan(Date.now() + 2 * HOUR);
    await runInDurableObject(state, (_object, { storage }) => {
      const saved = storage.kv.get<object>("subscription:sub_1")!;
      storage.kv.put("subscription:sub_1", { ...saved, expiresAt: Date.now() - 1 });
    });
    expect(await state.openDelivery("sub_1", "e6")).toBeNull();
    expect(await runDurableObjectAlarm(state)).toBe(true);
    const left = await runInDurableObject(state, (_object, { storage }) => [...storage.kv.list()].map(([key]) => key));
    expect(left).toEqual(["draft", "verified:https://hooks.receiver.dev/a"]);
    expect(await alarm()).toBeGreaterThan(Date.now() + 23 * HOUR);
  });
});

describe("the alarm", () => {
  const age = (state: ReturnType<typeof userState>, ms: number) =>
    runInDurableObject(state, (_object, { storage }) => {
      const draft = storage.kv.get<Draft>("draft")!;
      storage.kv.put("draft", { ...draft, changedAt: draft.changedAt - ms });
    });

  it("is set for 24 hours after the last change", async () => {
    const state = userState(someone());
    const draft = draftOf(await state.addToDraft(apples(1)));
    expect(await runInDurableObject(state, (_object, { storage }) => storage.getAlarm())).toBe(draft.changedAt + DRAFT_LIFETIME_MS);
  });

  it("clears a draft that nobody touched for a day", async () => {
    const state = userState(someone());
    await state.addToDraft(apples(1));
    await age(state, DRAFT_LIFETIME_MS);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await state.getDraft()).toBeNull();
  });

  it("keeps a younger draft and sets itself again", async () => {
    const state = userState(someone());
    await state.addToDraft(apples(1));
    await age(state, DRAFT_LIFETIME_MS - 60_000);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await state.getDraft()).not.toBeNull();
    expect(await runInDurableObject(state, (_object, { storage }) => storage.getAlarm())).not.toBeNull();
  });
});
