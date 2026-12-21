import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/auth";
import { fetchClientMetadataResource } from "../src/cimd-fetch";
import { claimsOf, connectAgain, MCP_RESOURCE, newSignedInUser, type SignedIn } from "./auth";
import { callTool, rawRpc } from "./mcp";

describe("signing in (OAuth discovery)", () => {
  it("answers /mcp without a token with 401 and a pointer to the protected-resource metadata", async () => {
    const response = await rawRpc(null, "tools/list");
    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('resource_metadata="http://localhost/.well-known/oauth-protected-resource');
  });

  it("refuses a made-up token with 401", async () => {
    const response = await rawRpc("not-a-real-token", "tools/list");
    expect(response.status).toBe(401);
  });

  it("publishes protected-resource metadata naming our auth server", async () => {
    const response = await exports.default.fetch("http://localhost/.well-known/oauth-protected-resource");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(metadata.resource).toBe(MCP_RESOURCE);
    expect(metadata.authorization_servers).toEqual(["http://localhost/api/auth"]);
  });

  it("publishes authorization-server metadata with PKCE and Client ID Metadata Documents", async () => {
    const response = await exports.default.fetch("http://localhost/.well-known/oauth-authorization-server/api/auth");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata.issuer).toBe("http://localhost/api/auth");
    expect(metadata.code_challenge_methods_supported).toContain("S256");
    expect(metadata.client_id_metadata_document_supported).toBe(true);
  });

  it("issues a token bound to this server, for the user and their company", async () => {
    const user = await newSignedInUser("alice");
    const claims = claimsOf(user.token);
    // The audience is this server's /mcp (plus the userinfo endpoint, because the app asked for openid).
    expect([claims.aud].flat()).toContain(MCP_RESOURCE);
    expect(claims.sub).toBe(user.userId);
    expect(typeof claims.org_id).toBe("string");
  });
});

describe("companies", () => {
  it("gives each new user their own company", async () => {
    const alice = await newSignedInUser("alice");
    const bob = await newSignedInUser("bob");
    expect(alice.orgId).not.toBe(bob.orgId);
  });
  // The sales tools' tenant-isolation tests (one company never sees another's sales)
  // are in test/sales.test.ts.
});

describe("roles: list_company_members is for admins only", () => {
  let admin: SignedIn;
  let member: SignedIn;
  let memberToken: string;

  beforeAll(async () => {
    admin = await newSignedInUser("admin");
    member = await newSignedInUser("member");
    // The admin's company takes on a second person, as a plain member.
    await createAuth(env).api.addMember({ body: { userId: member.userId, organizationId: admin.orgId, role: "member" } });
    // The member now belongs to two companies, so connecting asks which one: they pick the admin's.
    memberToken = await connectAgain(member, admin.orgId);
  });

  it("puts the company the member picked in the token", () => {
    expect(claimsOf(memberToken).org_id).toBe(admin.orgId);
  });

  it("lets the admin list the company's members", async () => {
    const result = await callTool(admin.token, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    const members = (result.structuredContent as { members: { email: string; role: string }[] }).members;
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: admin.email, role: "admin" }),
        expect.objectContaining({ email: member.email, role: "member" }),
      ]),
    );
  });

  it("refuses a member with a clear 403-style error", async () => {
    const result = await callTool(memberToken, "list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(result.content[0]!.text).not.toContain(admin.email);
  });

  it("cuts off a removed member on their next call, though their token hasn't expired", async () => {
    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ?1 AND organizationId = ?2`)
      .bind(member.userId, admin.orgId)
      .run();
    const response = await rawRpc(memberToken, "tools/list");
    expect(response.status).toBe(403);
  });
});

describe("Client ID Metadata Document fetcher", () => {
  afterEach(() => vi.restoreAllMocks());

  // Pretend the app's server answered with this status, without going to the internet.
  function answerWith(status: number) {
    return vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(status === 304 ? null : "{}", { status }));
  }

  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect`, async () => {
      answerWith(status);
      await expect(fetchClientMetadataResource("https://app.example.com/client.json")).rejects.toThrow(/redirect/);
    });
  }

  it("lets 304 Not Modified through, so a cached document can be revalidated", async () => {
    answerWith(304);
    const response = await fetchClientMetadataResource("https://app.example.com/client.json");
    expect(response.status).toBe(304);
  });

  it("asks fetch not to follow redirects by itself", async () => {
    const spy = answerWith(200);
    await fetchClientMetadataResource("https://app.example.com/client.json");
    expect(spy.mock.calls[0]![1]?.redirect).toBe("manual");
  });

  it("refuses plain http", async () => {
    await expect(fetchClientMetadataResource("http://example.com/client.json")).rejects.toThrow(/https/);
  });

  it("refuses URLs that carry credentials", async () => {
    await expect(fetchClientMetadataResource("https://user:pass@example.com/client.json")).rejects.toThrow(/credentials/);
  });
});
