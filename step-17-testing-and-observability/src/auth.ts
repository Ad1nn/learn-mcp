import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { APP_SCOPES } from "./scopes";

// The two roles a person can have inside their company. Admins can see who else is in it.
export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

// The address of this server's MCP endpoint. Access tokens are issued FOR this
// address (their "audience"), so a token minted for another server is refused here.
export function mcpResource(env: Env): string {
  return `${env.BETTER_AUTH_URL}/mcp`;
}

// Better Auth is built fresh for every request from the request's env. Nothing about
// users, sessions or tokens is kept in memory: it all lives in the D1 database.
export function createAuth(env: Env) {
  const auth = betterAuth({
    // Where this Worker is reachable (http://localhost:8787 locally, the workers.dev URL
    // when deployed). Better Auth's routes live under /api/auth, so that is also the
    // OAuth "issuer" that clients see.
    baseURL: env.BETTER_AUTH_URL,
    // Signs cookies and the sign-in links. A long random value, kept in .dev.vars
    // locally and as a Wrangler secret in production, never in code.
    secret: env.BETTER_AUTH_SECRET,
    // Better Auth talks to D1 directly: users, sessions, OAuth clients and tokens all live there.
    database: env.AUTH_DB,

    // People sign in with an email address and a password. (Step 4's optional
    // extra swaps in single sign-on for companies that want it.)
    emailAndPassword: { enabled: true, minPasswordLength: 10 },

    // The JWT plugin's own /token route would hand out session JWTs that look like access
    // tokens. Only the OAuth flow should issue tokens for /mcp, so it is switched off.
    disabledPaths: ["/token"],

    // Rate limits (Better Auth turns them on in production) are counted in D1, not in
    // memory, because Cloudflare runs many copies of this Worker.
    rateLimit: { storage: "database" },

    databaseHooks: {
      session: {
        create: {
          // Runs whenever someone signs in (or signs up, which signs them in).
          // A session starts in the person's first company, so the OAuth flow always
          // knows which company the token is for. Everyone belongs to a company: on a
          // person's FIRST sign-in they have none yet, so we create a personal company
          // for them, with them as its admin.
          // (The return type is written out because TypeScript can't work it out on its
          // own here: this hook calls auth.api, and auth is still being defined.)
          before: async (session): Promise<{ data: typeof session }> => {
            let orgId = await firstCompanyOf(env, session.userId);
            if (!orgId) {
              const user = await env.AUTH_DB.prepare(`SELECT name, email FROM user WHERE id = ?1`)
                .bind(session.userId)
                .first<{ name: string; email: string }>();
              const company: { id: string } | null = await auth.api.createOrganization({
                body: {
                  name: `${user?.name || user?.email || "My"}'s company`,
                  // Slugs must be unique. Not the user ID: someone removed from their first
                  // company gets a new one here, and the old one still has its slug.
                  slug: `personal-${crypto.randomUUID()}`,
                  // No session headers: this is the server acting, so Better Auth creates
                  // the company for this user even though users can't create companies
                  // themselves (allowUserToCreateOrganization below).
                  userId: session.userId,
                },
              });
              orgId = company?.id ?? null;
            }
            return { data: { ...session, activeOrganizationId: orgId } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens as JWTs, and publishes the public keys (JWKS) to check them.
      // disableSettingJwtHeader stops ordinary sign-ins sending a JWT back in a header.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants), members and roles.
      organization({
        // The person whose company it is starts as its admin.
        creatorRole: "admin",
        // Only the server creates companies (the personal one at sign-up) for now.
        allowUserToCreateOrganization: false,
        // Joining a company needs the invited address AND proof that it is yours. This server
        // sends no email, so an address has to be verified some other way (see TENANCY.md).
        requireEmailVerificationOnInvitation: true,
      }),

      // mcp() IS the OAuth server: it handles /oauth2/authorize, /oauth2/token and the
      // discovery documents, and binds every token to this MCP server's address.
      mcp({
        resource: mcpResource(env),
        // What an app may ask for. The first four are about signing in, the last three about our data
        // (scopes.ts). On the consent page the person can leave out the ones that change things.
        scopes: ["openid", "profile", "email", "offline_access", ...APP_SCOPES],
        // The pages this Worker serves for the human part of the flow (see pages.ts).
        loginPage: "/sign-in",
        consentPage: "/consent",
        // Dynamic Client Registration is deprecated in the 2026-07-28 spec but still
        // allowed, so older clients can register themselves. Clients that use a Client
        // ID Metadata Document (cimd below) never need it.
        allowDynamicClientRegistration: true,
        // MCP clients register without credentials of their own: that is how DCR works
        // for public apps. Registering grants nothing by itself: a person must still
        // sign in and press Allow on the consent page.
        allowUnauthenticatedClientRegistration: true,
        // Tokens last one hour; the client uses its refresh token to get a new one.
        accessTokenExpiresIn: 3600,
        // After sign-in and before consent: if the person belongs to more than one
        // company, ask which company this connection is for.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, isContinuation }) => {
            // The session's company must be one of theirs. It may not be: the page only claims
            // that one was picked, and they may have been removed since they signed in.
            if (!(await isMemberOf(env, session.userId, session.activeOrganizationId))) return true;
            return !isContinuation && (await countCompanies(env, session.userId)) > 1;
          },
          // The company chosen here is stored with the consent and the authorization
          // code, and comes back to customAccessTokenClaims as referenceId.
          consentReferenceId: async ({ session }) => {
            const orgId = typeof session.activeOrganizationId === "string" ? session.activeOrganizationId : null;
            if (!orgId || !(await isMemberOf(env, session.userId as string, orgId))) {
              throw new Error("No company is selected for this sign-in.");
            }
            return orgId;
          },
        },
        // Put the chosen company in the token as org_id. It is signed with the token,
        // so the model or the client can't change it.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
        // Better Auth is built per request here, so remember "resources already seeded"
        // for the life of the Worker copy instead of reading D1 on every request.
        resourceSeedScope: "process",
      }),

      // Client ID Metadata Documents: an app's client_id is a URL to a JSON file that
      // describes it (Claude's and ChatGPT's are on their own sites). This is the
      // way the 2026-07-28 spec prefers.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

async function firstCompanyOf(env: Env, userId: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(`SELECT organizationId FROM member WHERE userId = ?1 ORDER BY createdAt LIMIT 1`)
    .bind(userId)
    .first<{ organizationId: string }>();
  return row?.organizationId ?? null;
}

async function countCompanies(env: Env, userId: string): Promise<number> {
  const row = await env.AUTH_DB.prepare(`SELECT COUNT(*) AS n FROM member WHERE userId = ?1`)
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function isMemberOf(env: Env, userId: string, orgId: unknown): Promise<boolean> {
  if (typeof orgId !== "string" || orgId === "") return false;
  return (await findRole(env, userId, orgId)) !== null;
}

// The person's CURRENT role in a company, read from D1 every time it is needed, so a
// removal or a demotion takes effect on the very next call. null means not a member.
export async function findRole(env: Env, userId: string, orgId: string): Promise<Role | null> {
  const row = await env.AUTH_DB.prepare(`SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row ? toRole(row.role) : null;
}

// Anything we don't recognise gets the smallest rights.
export function toRole(role: string): Role {
  return role === "admin" ? "admin" : "member";
}
