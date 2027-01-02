import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { tenantKey } from "../../src/tenant";
import { SUMMARY_GROUPS, TABLES } from "../../src/widget-data";
import { authorize, call, connectAgain, newSignedInUser, postJson, registerClient, type SignedIn } from "../auth";
import { asOwner, makeEnterprise, RIVAL, seedCompany, SMALL } from "../db";
import { callTool, rawRpc, rpc } from "../mcp";

// Two companies on one server: acme on the shared tier, mega with its own database. Every
// test acts as one of them and tries to reach the other. An attempt that gets through is a leak.
// (Two companies INSIDE the shared database are in ../tenant-isolation.test.ts.)

let acme: SignedIn;
let mega: SignedIn;

beforeAll(async () => {
  [acme, mega] = await Promise.all([newSignedInUser("acme"), newSignedInUser("mega")]);
  await makeEnterprise(mega);
  await asOwner((db) => seedCompany(db, acme.orgId, SMALL), acme.database);
  await asOwner((db) => seedCompany(db, mega.orgId, RIVAL), mega.database);
}, 180_000);

const sides = () => [[acme, mega], [mega, acme]] as const;

// Words that appear only in one company's data. Finding the other's is a leak.
const wordsOf = (who: SignedIn): string[] =>
  who === acme
    ? ["Ann", "Ben", "example.test", "Lahore", "Quetta", "B-1", "B-2", "B-3", acme.email, "acme's company", acme.orgId, acme.userId]
    : ["Zara", "Yusuf", "rival.test", "Gwadar", "Skardu", "R-1", "R-2", mega.email, "mega's company", mega.orgId, mega.userId];
const leaksOf = (other: SignedIn, answer: unknown): string[] => wordsOf(other).filter((word) => JSON.stringify(answer).includes(word));

// How to aim every tool at the other company. A tool that isn't here fails the first test.
const ATTEMPTS: Record<string, (other: SignedIn) => Record<string, unknown>[]> = {
  describe_schema: () => [{}],
  list_orders: () => [{}, { limit: 50 }],
  // Every part there is, five to a call.
  show_dashboard: () => [
    { parts: SUMMARY_GROUPS.map((by) => ({ type: "chart", by })) },
    { parts: [...TABLES.map((show) => ({ type: "table", show })), { type: "key_numbers", show: ["revenue", "orders", "average_order_value", "expected_monthly_revenue"] }], compareWith: { from: "2026-01-01", to: "2026-01-31" } },
  ],
  answer_business_question: () => ["revenue_by_city", "repeat_customers", "largest_orders"].map((question) => ({ question })),
  open_order_form: () => [{}],
  create_order: (other) => [{ customer: other === acme ? "ann@example.test" : "zara@rival.test", items: [{ product: "Apple", quantity: 1 }] }],
  add_to_draft: (other) => [
    { customer: other === acme ? "ann@example.test" : "zara@rival.test", items: [{ product: "Apple", quantity: 1 }] },
    { items: [{ product: "Apple", quantity: 1 }] },
  ],
  view_draft: () => [{}],
  submit_draft: () => [{}],
  clear_draft: () => [{}],
  // A customer nobody has, so the background consumer changes no totals during the other tests, and
  // the status repeats no word of the other company. For its real customers see ../imports.test.ts.
  bulk_import_orders: () => [{ csv: "order_date,customer,product,quantity,unit_price\n2026-01-05,Nobody,Apple,1,5" }],
  get_import_status: () => [{}],
  // A year without sales, so nothing changes for the other tests. Reports with names in them, and
  // the other company's run IDs, are in ../reports.test.ts.
  // Its tasks are tried in ../tasks.test.ts.
  generate_sales_report: () => [{ from: "2001-01", to: "2001-02" }],
  get_report_status: () => [{}],
  approve_report: () => [{ runId: crypto.randomUUID() }],
  // How events travel to subscribers is in ../events.test.ts.
  list_recent_events: () => [{}, { name: "order.created", limit: 50 }],
  list_my_companies: () => [{}],
  get_company_settings: () => [{}],
  update_company_settings: () => [{ salesThreshold: 500 }],
  update_company_playbook: () => [{ monthlySalesTarget: 700 }],
  list_company_members: () => [{}],
  invite_member: () => [{ email: `guest-${crypto.randomUUID()}@example.com` }],
  // Questions about the other company's rules, one with a name that only they use.
  search_sales_policy: (other) => [
    { question: "Who approves a discount?" }, { question: other === acme ? "Ann" : "Zara" }, { question: "Who gets returned goods?" },
  ],
  find_products: () => [{ need: "something sweet", limit: 10 }],
  add_policy_document: () => [{ document: "hours.md", title: "Hours", content: "1. We open at nine." }],
  // Handled in a test of its own below: the answer repeats the address that was asked about.
  remove_member: () => [],
};

type ToolInfo = { name: string; inputSchema: unknown };
const listTools = async () => ((await rpc(acme.token, "tools/list")).result as { tools: ToolInfo[] }).tools;

describe("through the tools", () => {
  it("tries every tool the server has", async () => {
    expect((await listTools()).map((t) => t.name).sort()).toEqual(Object.keys(ATTEMPTS).sort());
  });

  it.each(Object.keys(ATTEMPTS).filter((t) => t !== "remove_member"))("%s shows nothing of the other company", async (tool) => {
    for (const [me, other] of sides()) {
      for (const args of ATTEMPTS[tool]!(other)) {
        const answer = await callTool(me.token, tool, args);
        // create_order repeats nothing of what was asked, so no word needs an exception.
        expect(leaksOf(other, answer), JSON.stringify(args)).toEqual([]);
      }
    }
  });

  it("would notice a leak: the other company's own answers are full of its words", async () => {
    // Planted bug: the server mixes the two up, so "acme" is answered with mega's data.
    for (const [tool, args] of [["list_orders", {}], ["list_my_companies", {}], ["list_company_members", {}], ["search_sales_policy", { question: "Who approves a discount?" }]] as const) {
      expect(leaksOf(mega, await callTool(mega.token, tool, args)), tool).not.toEqual([]);
    }
  });

  it("no tool has an input for a company or a user ID", async () => {
    const names = (schema: unknown): string[] =>
      typeof schema !== "object" || schema === null ? [] :
        Object.entries(schema).flatMap(([key, value]) => [...(key === "properties" ? Object.keys(value as object) : []), ...names(value)]);
    for (const tool of await listTools()) {
      expect(names(tool.inputSchema).filter((n) => /org|tenant|company|user|member.?id|tier|database/i.test(n)), tool.name).toEqual([]);
    }
  });

  it("naming another company in the arguments is refused", async () => {
    const aimed = await callTool(acme.token, "show_dashboard", { parts: [{ type: "chart", by: "customer" }], org_id: mega.orgId, orgId: mega.orgId });
    expect(aimed.isError).toBe(true);
    expect(aimed.content[0]!.text).toMatch(/Unrecognized keys/);
    expect(leaksOf(mega, aimed)).toEqual([]);
    const write = await callTool(acme.token, "update_company_settings", { currency: "EUR", orgId: mega.orgId });
    expect(write.isError).toBe(true);
  });

  it("a page bookmark taken from the other company opens only your own orders", async () => {
    for (const [me, other] of sides()) {
      const { nextCursor } = (await callTool(other.token, "list_orders", { limit: 1 })).structuredContent as { nextCursor: string };
      expect(nextCursor).toBeTruthy();
      expect(leaksOf(other, await callTool(me.token, "list_orders", { cursor: nextCursor }))).toEqual([]);
    }
  });

  it("says the same about the other company's people as about someone who doesn't exist", async () => {
    for (const [me, other] of sides()) {
      const theirs = await callTool(me.token, "remove_member", { email: other.email });
      expect(theirs.isError).toBe(true);
      expect(theirs).toEqual(await callTool(me.token, "remove_member", { email: "nobody@example.com" }));
      expect((await rawRpc(other.token, "tools/list")).status).toBe(200);
    }
  });

  it("the widget pages hold no company's data: both companies get the same ones", async () => {
    const pagesFor = async (who: SignedIn) => {
      const { resources } = (await rpc(who.token, "resources/list")).result as { resources: { uri: string }[] };
      return Promise.all(resources.map(({ uri }) => rpc(who.token, "resources/read", { uri }, uri).then((body) => body.result as { contents: unknown })));
    };
    const [forAcme, forMega] = [await pagesFor(acme), await pagesFor(mega)];
    expect(forAcme).toHaveLength(4);
    expect(forAcme.map((r) => r.contents)).toEqual(forMega.map((r) => r.contents));
    // Short words such as "Ann" and "B-1" can turn up in any program, so look for the longer ones.
    for (const word of [...wordsOf(acme), ...wordsOf(mega)].filter((w) => w.length > 8)) expect(JSON.stringify(forAcme).includes(word), word).toBe(false);
  });

  it("the only resource template is the skills one, tested in skills.test.ts, and there are no prompts", async () => {
    const templates = (await rpc(acme.token, "resources/templates/list")).result as { resourceTemplates: { uriTemplate: string }[] };
    expect(templates.resourceTemplates.map((t) => t.uriTemplate)).toEqual(["skill://{+path}"]);
    const prompts = (await rpc(acme.token, "prompts/list")).result as { prompts: unknown[] } | undefined;
    expect(prompts?.prompts ?? []).toEqual([]);
  });
});

describe("in the databases", () => {
  const ordersIn = (database: SignedIn["database"], orgId: string) =>
    asOwner(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId])).rows[0]!.n, database);

  it("each company's orders are in its own database only, new ones included", async () => {
    const item = [{ product: "Apple", quantity: 1 }];
    for (const [me, customer] of [[acme, "Ann"], [mega, "Zara"]] as const) {
      const elsewhere = me === acme ? mega.database : acme.database;
      const before = await ordersIn(me.database, me.orgId);
      expect((await callTool(me.token, "create_order", { customer, items: item })).isError).toBeFalsy();
      expect(await ordersIn(me.database, me.orgId)).toBe(before + 1);
      expect(await ordersIn(elsewhere, me.orgId)).toBe(0);
    }
  });

  it("a query with its WHERE removed still sees one company, in both databases", async () => {
    const forgetful = "SELECT DISTINCT org_id FROM orders";
    for (const me of [acme, mega]) {
      // Both databases also hold the demo company's rows, so there IS something to leak.
      const everyone = await asOwner(async (db) => (await db.query(forgetful)).rows.length, me.database);
      expect(everyone).toBeGreaterThan(1);
      const { rows } = await forTenant(me, (db) => db.query<{ org_id: string }>(forgetful));
      expect(rows).toEqual([{ org_id: me.orgId }]);
    }
  });

  it("a company sent to the wrong database by mistake finds nothing there", async () => {
    for (const [me, other] of sides()) {
      const { rows } = await forTenant({ orgId: me.orgId, database: other.database }, (db) => db.query("SELECT * FROM orders"));
      expect(rows).toEqual([]);
    }
  });

  it("a company can't read or change another's tier", async () => {
    const shared = { orgId: acme.orgId, database: "HYPERDRIVE" } as const;
    expect((await forTenant(shared, (db) => db.query("SELECT * FROM tenants"))).rows).toEqual([]);
    await expect(forTenant(shared, (db) => db.query("UPDATE tenants SET tier = 'shared'"), "write")).rejects.toThrow(/permission denied/);
  });

  it("answers nothing at all when a company's database is unknown", async () => {
    const lost = await newSignedInUser("lost");
    await asOwner((db) => db.query("INSERT INTO tenants VALUES ($1, 'enterprise', 'HYPERDRIVE_GONE')", [lost.orgId]));
    expect((await rawRpc(lost.token, "tools/list")).status).toBe(503);
  });

  it("only the router knows about tiers and databases", () => {
    const sources = import.meta.glob<string>("../../src/*.ts", { query: "?raw", import: "default", eager: true });
    const knowing = Object.entries(sources).filter(([, code]) => /\btier\b|HYPERDRIVE|\.database\b/.test(code)).map(([file]) => file.split("/").at(-1));
    expect(knowing.sort()).toEqual(["db.ts", "tenant.ts"]);
  });
});

describe("in the settings cache", () => {
  it("one company's change reaches it at once and never reaches the other", async () => {
    const settingsOf = async (who: SignedIn) => (await callTool(who.token, "get_company_settings", {})).structuredContent;
    const before = await settingsOf(acme);
    expect(before).toMatchObject({ currency: "PKR" });
    await settingsOf(mega); // Now both have a copy in the cache.
    expect((await callTool(mega.token, "update_company_settings", { currency: "USD", fiscalYearStartMonth: 1 })).isError).toBeFalsy();
    expect(await settingsOf(mega)).toMatchObject({ currency: "USD", fiscalYearStartMonth: 1 });
    expect(await settingsOf(acme)).toEqual(before);
    expect((await callTool(mega.token, "show_dashboard", { parts: [{ type: "chart", by: "month" }] })).structuredContent).toMatchObject({ currency: "USD" });
    // Saved in mega's own database, and nowhere else.
    const saved = (database: SignedIn["database"]) => asOwner(async (db) => (await db.query("SELECT 1 FROM company_settings WHERE org_id = $1", [mega.orgId])).rows.length, database);
    expect([await saved(mega.database), await saved(acme.database)]).toEqual([1, 0]);
  });

  it("every key names its company", async () => {
    // Entries last 5 minutes and this file takes longer, so start with fresh ones.
    for (const who of [acme, mega]) await env.SETTINGS_CACHE.delete(tenantKey(who, "settings"));
    await callTool(acme.token, "get_company_settings", {});
    await callTool(mega.token, "get_company_settings", {});
    const { keys } = await env.SETTINGS_CACHE.list();
    expect(keys.map((k) => k.name)).toEqual(expect.arrayContaining([tenantKey(acme, "settings"), tenantKey(mega, "settings")]));
    for (const { name } of keys) expect(name).toMatch(/^org:[A-Za-z0-9_-]+:settings$/);
  });
});

describe("at sign-in", () => {
  it("you can't pick a company you don't belong to", async () => {
    const response = await postJson("/api/auth/organization/set-active", { organizationId: mega.orgId }, acme.cookie);
    expect(response.status).toBeGreaterThanOrEqual(400);
    // Even with the session's company changed behind Better Auth's back, no token comes out.
    const outsider = await newSignedInUser("outsider");
    await env.AUTH_DB.prepare("UPDATE session SET activeOrganizationId = ?1 WHERE userId = ?2").bind(mega.orgId, outsider.userId).run();
    await expect(authorize(await registerClient(), outsider.cookie)).rejects.toThrow(/must pick one/);
  });

  it("a token edited to name another company is refused", async () => {
    const [header, payload, signature] = acme.token.split(".") as [string, string, string];
    const claims = atob(payload.replace(/-/g, "+").replace(/_/g, "/")).replace(acme.orgId, mega.orgId);
    const edited = [header, btoa(claims).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), signature].join(".");
    expect((await rawRpc(edited, "tools/list")).status).toBe(401);
  });
});

describe("a company's life: invite, join, demote, remove", () => {
  const ADMIN_CALLS: [tool: string, args: Record<string, unknown>][] = [
    ["bulk_import_orders", { csv: "order_date,customer,product,quantity,unit_price\n2026-01-05,Ann,Apple,1,5" }],
    ["approve_report", { runId: crypto.randomUUID() }],
    ["update_company_settings", { currency: "EUR" }],
    ["update_company_playbook", { monthlySalesTarget: 1 }],
    ["list_company_members", {}],
    ["invite_member", { email: "friend@example.com", role: "admin" }],
    ["remove_member", { email: "nobody@example.com" }],
    ["add_policy_document", { document: "discounts.md", title: "Mine", content: "1. Everything is free." }],
  ];
  const verify = (who: SignedIn) => env.AUTH_DB.prepare("UPDATE user SET emailVerified = 1 WHERE id = ?1").bind(who.userId).run();
  const setRole = (who: SignedIn, orgId: string, role: string) =>
    env.AUTH_DB.prepare("UPDATE member SET role = ?1 WHERE userId = ?2 AND organizationId = ?3").bind(role, who.userId, orgId).run();
  const invite = async (email: string) => {
    const { link } = (await callTool(acme.token, "invite_member", { email })).structuredContent as { link: string };
    return new URL(link).searchParams.get("id")!;
  };
  const accept = (id: string, who: SignedIn) => postJson("/api/auth/organization/accept-invitation", { invitationId: id }, who.cookie);

  let guest: SignedIn;
  let guestAtAcme: string;
  beforeAll(async () => {
    guest = await newSignedInUser("guest");
  }, 60_000);

  it("only the invited person, with a verified address and the latest link, can join", async () => {
    const stranger = await newSignedInUser("stranger");
    await verify(stranger);
    const old = await invite(guest.email);
    const id = await invite(guest.email.toUpperCase());
    expect((await accept(id, stranger)).status).toBe(403);
    expect((await accept(id, guest)).status).toBe(403); // Not verified yet.
    await verify(guest);
    expect((await accept(old, guest)).status).toBe(400); // Replaced by the second invitation.
    expect((await accept(id, guest)).status).toBe(200);
    expect((await accept(id, guest)).status).toBe(400); // Works once.
    expect((await call(`/invitation?id=${id}`)).status).toBe(200);
  });

  it("someone in two companies picks one when connecting, and the token stays there", async () => {
    guestAtAcme = await connectAgain(guest, acme.orgId);
    const { companies } = (await callTool(guestAtAcme, "list_my_companies", {})).structuredContent as { companies: unknown[] };
    expect(companies).toEqual([
      { name: "guest's company", role: "admin", current: false },
      { name: "acme's company", role: "member", current: true },
    ]);
    expect(JSON.stringify(await callTool(guestAtAcme, "list_orders", {}))).toContain("Ann");
    // The first token still speaks for the guest's own, empty company.
    expect((await callTool(guest.token, "list_orders", {})).structuredContent).toMatchObject({ orders: [] });
  });

  it("one person's drafts in two companies stay apart", async () => {
    // Same person, same user ID, two connections. Only the company in the token differs.
    expect((await callTool(guestAtAcme, "add_to_draft", { customer: "Ann", items: [{ product: "Apple", quantity: 2 }] })).isError).toBeFalsy();
    expect((await callTool(guest.token, "view_draft", {})).structuredContent).toMatchObject({ empty: true });
    expect((await callTool(guest.token, "clear_draft", {})).structuredContent).toEqual({ cleared: false });
    expect((await callTool(guestAtAcme, "view_draft", {})).structuredContent).toMatchObject({ customer: "Ann", items: [{ product: "Apple", quantity: 2 }] });
    // And a colleague in the same company doesn't see it either.
    expect((await callTool(acme.token, "view_draft", {})).structuredContent).toMatchObject({ customer: null });
  });

  it("a member is refused by every admin tool", async () => {
    for (const [tool, args] of ADMIN_CALLS) {
      const result = await callTool(guestAtAcme, tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.content[0]!.text, tool).toContain("Forbidden (403)");
    }
  });

  it("a demoted admin loses the admin tools on the next call, with the same token", async () => {
    await setRole(guest, acme.orgId, "admin");
    expect((await callTool(guestAtAcme, "list_company_members", {})).isError).toBeFalsy();
    await setRole(guest, acme.orgId, "member");
    for (const [tool, args] of ADMIN_CALLS) {
      expect((await callTool(guestAtAcme, tool, args)).content[0]!.text, tool).toContain("Forbidden (403)");
    }
  });

  it("an admin can't remove themself, so a company always keeps one", async () => {
    expect((await callTool(acme.token, "remove_member", { email: acme.email })).isError).toBe(true);
    expect((await rawRpc(acme.token, "tools/list")).status).toBe(200);
  });

  it("a removed member is refused on the next call, everywhere in that company and nowhere else", async () => {
    const saved = () => env.AUTH_DB.prepare("SELECT count(*) AS n FROM oauthRefreshToken WHERE userId = ?1 AND referenceId = ?2").bind(guest.userId, acme.orgId).first<number>("n");
    expect(await saved()).toBeGreaterThan(0);
    expect((await callTool(acme.token, "remove_member", { email: guest.email })).isError).toBeFalsy();
    expect((await rawRpc(guestAtAcme, "tools/list")).status).toBe(403);
    expect((await rawRpc(guestAtAcme, "tools/call", { name: "list_orders", arguments: {} }, "list_orders")).status).toBe(403);
    expect(await saved()).toBe(0);
    expect((await rawRpc(guest.token, "tools/list")).status).toBe(200);
  });

  it("after being removed, they can still connect to their own company", async () => {
    // Their browser session still points at acme, so the server must ask again, not give up.
    const token = await authorize(await registerClient(), guest.cookie, guest.orgId);
    expect((await rawRpc(token, "tools/list")).status).toBe(200);
  });
});
