import { describe, expect, it } from "vitest";
import { tenantEnvelope, tenantEnvelopeSchema, tenantFromAuthInfo, tenantKey, tenantObjectName, toAuthInfo, type TenantContext } from "../../src/tenant";

const ctx: TenantContext = { orgId: "acme", userId: "ann", role: "admin", tier: "shared", database: "HYPERDRIVE" };
const other: TenantContext = { ...ctx, orgId: "mega" };

describe("names that carry the company", () => {
  it("tenantKey starts with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:acme:settings");
    expect(tenantKey(ctx, "settings")).not.toBe(tenantKey(other, "settings"));
  });

  it("tenantKey can't be tricked into another company's key, or another key of the same one", () => {
    expect(tenantKey({ orgId: "acme:settings" }, "x")).not.toBe(tenantKey(ctx, "settings", "x"));
    expect(tenantKey(ctx, "a:b")).not.toBe(tenantKey(ctx, "a", "b"));
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
    expect(() => tenantKey(ctx)).toThrow();
  });

  it("tenantObjectName differs per company, also for the same person", () => {
    expect(tenantObjectName(ctx)).toBe("org:acme:user:ann");
    expect(tenantObjectName(other)).toBe("org:mega:user:ann");
  });

  it("the envelope carries company, person and request, and never a role that could go stale", () => {
    expect(tenantEnvelope(ctx, "r1")).toEqual({ orgId: "acme", userId: "ann", requestId: "r1" });
    expect(tenantEnvelope(ctx).requestId).not.toBe(tenantEnvelope(ctx).requestId);
    expect(tenantEnvelopeSchema.safeParse({ orgId: "acme", userId: "ann" }).success).toBe(false);
    expect(tenantEnvelopeSchema.safeParse({ ...tenantEnvelope(ctx), role: "admin" }).success).toBe(false);
  });
});

describe("the context the tools receive", () => {
  it("can't be changed by a tool, and is refused when it is missing or malformed", () => {
    const given = tenantFromAuthInfo(toAuthInfo("http://localhost/mcp", {}, ctx));
    expect(given).toEqual(ctx);
    expect(() => { given.orgId = "mega"; }).toThrow();
    expect(() => tenantFromAuthInfo(undefined)).toThrow();
    expect(() => tenantFromAuthInfo(toAuthInfo("http://localhost/mcp", {}, { ...ctx, orgId: "acme:x" }))).toThrow();
  });
});
