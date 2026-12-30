import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import type { TenantContext } from "../src/tenant";

// Signs a test user in the way Claude does it: register an app, sign in, approve the
// consent screen and swap the code for an access token. Every step goes through the
// real Worker, so these helpers test the OAuth flow itself, not a shortcut around it.

const ORIGIN = "http://localhost";
// A loopback address, like a desktop app uses. (Real web apps must use https.)
const REDIRECT_URI = "http://127.0.0.1:9999/callback";
const ALL_SCOPES = "openid profile email offline_access sales:read sales:write company:admin";
export const MCP_RESOURCE = `${ORIGIN}/mcp`;

export type SignedIn = { token: string; userId: string; orgId: string; email: string; cookie: string; database: TenantContext["database"] };

export function call(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // Better Auth refuses cookie-carrying POSTs without a matching Origin (CSRF protection).
  headers.set("Origin", ORIGIN);
  if (init.cookie) headers.set("Cookie", init.cookie);
  return exports.default.fetch(`${ORIGIN}${path}`, { ...init, headers, redirect: "manual" });
}

export function postJson(path: string, body: unknown, cookie?: string): Promise<Response> {
  return call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cookie });
}

// Keeps just "name=value" of each Set-Cookie, ready to send back as a Cookie header.
function cookiesFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// Dynamic Client Registration: the fallback for apps without a Client ID Metadata Document.
export async function registerClient(): Promise<string> {
  const response = await postJson("/api/auth/oauth2/register", {
    client_name: "vitest",
    // A desktop-style ("native") app may use a loopback redirect; web apps must use https.
    application_type: "native",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return ((await response.json()) as { client_id: string }).client_id;
}

export async function signUp(email: string, name: string): Promise<{ cookie: string; userId: string }> {
  const response = await postJson("/api/auth/sign-up/email", { email, name, password: "correct horse battery" });
  expect(response.status, await response.clone().text()).toBe(200);
  const body = (await response.json()) as { user: { id: string } };
  return { cookie: cookiesFrom(response), userId: body.user.id };
}

// The browser part of OAuth, with an existing session cookie. Returns the access token.
// If the user belongs to several companies, chooseOrgId picks one on /select-company.
// allowed: what the person leaves ticked on the consent page. The app always asks for everything.
export async function authorize(clientId: string, cookie: string, chooseOrgId?: string, allowed = ALL_SCOPES): Promise<string> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: ALL_SCOPES,
    state: "test-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
  });
  let response = await call(`/api/auth/oauth2/authorize?${query}`, { cookie });
  let location = new URL(response.headers.get("Location") ?? "", ORIGIN);

  if (location.pathname === "/select-company") {
    expect(chooseOrgId, "this user has several companies, so the test must pick one").toBeDefined();
    const setActive = await postJson("/api/auth/organization/set-active", { organizationId: chooseOrgId }, cookie);
    expect(setActive.status, await setActive.clone().text()).toBe(200);
    response = await postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: location.search.slice(1) }, cookie);
    expect(response.status, await response.clone().text()).toBe(200);
    location = new URL(((await response.json()) as { url: string }).url, ORIGIN);
  }

  // First time for this app: the consent page. Press "Allow".
  expect(location.pathname, `expected the consent page, got ${location.href}`).toBe("/consent");
  const consentPageHtml = await (await call(`/consent${location.search}`, { cookie })).text();
  expect(consentPageHtml).toContain("Allow");
  const consent = await postJson("/api/auth/oauth2/consent", { accept: true, scope: allowed, oauth_query: location.search.slice(1) }, cookie);
  expect(consent.status, await consent.clone().text()).toBe(200);
  const redirect = new URL(((await consent.json()) as { url: string }).url);
  const code = redirect.searchParams.get("code");
  expect(code, redirect.href).toBeTruthy();

  // The app swaps the one-time code (plus the PKCE verifier) for tokens.
  const tokenResponse = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: MCP_RESOURCE,
    }),
  });
  expect(tokenResponse.status, await tokenResponse.clone().text()).toBe(200);
  return ((await tokenResponse.json()) as { access_token: string }).access_token;
}

// Reads the claims of a JWT we were just given (no checks: the server does those).
export function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
}

let clientId: string | undefined;

// A brand-new user, signed up and connected, with their personal company.
export async function newSignedInUser(label: string): Promise<SignedIn> {
  clientId ??= await registerClient();
  const email = `${label}-${crypto.randomUUID()}@example.com`;
  const { cookie, userId } = await signUp(email, label);
  const token = await authorize(clientId, cookie);
  const orgId = claimsOf(token).org_id as string;
  // Every new company starts on the shared tier. makeEnterprise (test/db.ts) moves it.
  return { token, userId, orgId, email, cookie, database: "HYPERDRIVE" };
}

export async function connectAgain(user: SignedIn, chooseOrgId?: string, allowed?: string): Promise<string> {
  // A person who narrows what an app may do is asked again, so that needs an app of its own.
  if (allowed) return authorize(await registerClient(), user.cookie, chooseOrgId, allowed);
  clientId ??= await registerClient();
  return authorize(clientId, user.cookie, chooseOrgId);
}
