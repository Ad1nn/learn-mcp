import { createAuth, toRole, type Role } from "./auth";
import type { TenantContext } from "./tenant";

// The people in a company. This is sign-in data, so it lives in D1 with the rest of Better Auth.
//
// Better Auth's own invite and remove endpoints expect a browser session. A tool call has the
// app's access token instead, so these functions write through Better Auth's database adapter.
// That skips the endpoints' permission checks: the caller (company-tools.ts) must have checked
// that ctx's person is an admin, and every query here must name ctx's company.

// Something the person can put right. Its message goes to the model as it is.
export class MemberProblem extends Error {}

const adapterOf = async (env: Env) => (await createAuth(env).$context).adapter;
const is = (field: string, value: string) => ({ field, value });

// Only the person's own memberships. This is the one query that looks beyond ctx's company.
export async function listCompaniesOf(env: Env, ctx: TenantContext): Promise<{ name: string; role: Role; current: boolean }[]> {
  const { results } = await env.AUTH_DB.prepare(
    `SELECT o.id AS id, o.name AS name, m.role AS role FROM member m JOIN organization o ON o.id = m.organizationId
     WHERE m.userId = ?1 ORDER BY m.createdAt`,
  )
    .bind(ctx.userId)
    .all<{ id: string; name: string; role: string }>();
  return results.map((c) => ({ name: c.name, role: toRole(c.role), current: c.id === ctx.orgId }));
}

export async function listMembers(env: Env, ctx: TenantContext): Promise<{ name: string; email: string; role: Role; joinedAt: string }[]> {
  const { results } = await env.AUTH_DB.prepare(
    `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
     FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?1 ORDER BY m.createdAt`,
  )
    .bind(ctx.orgId)
    .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
  // D1 may return dates as numbers or strings: show them all the same way.
  return results.map((m) => ({ ...m, role: toRole(m.role), joinedAt: new Date(m.joinedAt).toISOString() }));
}

// Everyone who is in the company at this moment, for sending events to those who subscribed.
export async function memberIds(env: Env, orgId: string): Promise<string[]> {
  const { results } = await env.AUTH_DB.prepare("SELECT userId FROM member WHERE organizationId = ?1").bind(orgId).all<{ userId: string }>();
  return results.map((m) => m.userId);
}

const INVITATION_HOURS = 48;

export async function inviteMember(env: Env, ctx: TenantContext, email: string, role: Role): Promise<{ link: string; expiresAt: string }> {
  const db = await adapterOf(env);
  const address = email.toLowerCase(); // Better Auth keeps every address in lower case.
  if (await findMember(env, ctx, address)) throw new MemberProblem("That person is already in your company.");

  // Only one invitation per person stays open, so an older link with another role stops working.
  await db.updateMany({
    model: "invitation",
    where: [is("organizationId", ctx.orgId), is("email", address), is("status", "pending")],
    update: { status: "canceled" },
  });
  const expiresAt = new Date(Date.now() + INVITATION_HOURS * 3_600_000);
  const invitation = await db.create<Record<string, unknown>, { id: string }>({
    model: "invitation",
    data: { organizationId: ctx.orgId, email: address, role, status: "pending", inviterId: ctx.userId, expiresAt, createdAt: new Date() },
  });
  return { link: `${env.BETTER_AUTH_URL}/invitation?id=${encodeURIComponent(invitation.id)}`, expiresAt: expiresAt.toISOString() };
}

type Member = { id: string; userId: string; name: string };

export async function memberToRemove(env: Env, ctx: TenantContext, email: string): Promise<Member> {
  // The same answer for a stranger and for someone who is only in another company.
  const member = await findMember(env, ctx, email.toLowerCase());
  if (!member) throw new MemberProblem("Nobody in your company has that email address.");
  // So a company always keeps at least one admin: the one doing the removing.
  if (member.userId === ctx.userId) throw new MemberProblem("You can't remove yourself. Ask another admin of your company to do it.");
  return member;
}

export async function removeMember(env: Env, ctx: TenantContext, email: string): Promise<{ userId: string }> {
  const member = await memberToRemove(env, ctx, email);
  const db = await adapterOf(env);

  // From this moment every request of theirs is refused, because tenant.ts looks for this row.
  await db.deleteMany({ model: "member", where: [is("id", member.id), is("organizationId", ctx.orgId)] });
  // Also end their saved sign-ins and approvals for this company, so no app keeps asking for
  // new tokens that can't be used. referenceId is the company (consentReferenceId in auth.ts).
  const theirs = [is("userId", member.userId), is("referenceId", ctx.orgId)];
  await db.deleteMany({ model: "oauthRefreshToken", where: theirs });
  await db.deleteMany({ model: "oauthConsent", where: theirs });
  return { userId: member.userId };
}

async function findMember(env: Env, ctx: TenantContext, address: string): Promise<Member | null> {
  return env.AUTH_DB.prepare(
    `SELECT m.id AS id, m.userId AS userId, u.name AS name FROM member m JOIN user u ON u.id = m.userId
     WHERE m.organizationId = ?1 AND u.email = ?2`,
  )
    .bind(ctx.orgId, address)
    .first<Member>();
}
