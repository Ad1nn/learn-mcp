import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth";
import { ADMIN, APP_SCOPES, READ, WRITE, type AppScope } from "./scopes";

// The small web pages a person sees while connecting this server in Claude or ChatGPT. The OAuth server (Better Auth) sends the browser here with a SIGNED copy of
// the app's request in the URL; each page posts that signed copy back (as oauth_query),
// so Better Auth can carry on exactly where it left off and nobody can tamper with it.
//
//   /sign-in         sign in, or create an account (a new account gets its own company)
//   /select-company  only if the person belongs to more than one company
//   /consent         "Allow <app> to use your sales data?"
//
// One more page has nothing to do with connecting an app:
//   /invitation      join a company you were invited to

// Every page is plain HTML with a little script. No framework and no outside files.
function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom sales</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { max-width: 24rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin-top: 0.8rem; font-weight: 600; }
  input, select { width: 100%; box-sizing: border-box; padding: 0.5rem; font: inherit; }
  button { margin-top: 1rem; padding: 0.55rem 1rem; font: inherit; cursor: pointer; }
  .row { display: flex; gap: 0.5rem; }
  .choice { font-weight: normal; }
  .choice input { width: auto; }
  .muted { opacity: 0.75; font-size: 0.9rem; }
  #error { color: #c62828; min-height: 1.5rem; }
</style>
</head>
<body>
${body}
<p id="error" role="alert"></p>
<script>
// Keep only the signed part of this page's query string, the same way Better Auth's
// own client does: "sig", the "ba_param" list of signed names, and those names.
function signedQuery() {
  const params = new URLSearchParams(location.search);
  const names = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || names.has(key)) out.append(key, value);
  }
  return out.toString();
}
// POST JSON to a Better Auth endpoint and follow the redirect it answers with.
async function post(path, body) {
  document.getElementById("error").textContent = "";
  const res = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, oauth_query: signedQuery() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    document.getElementById("error").textContent = data.message || data.error_description || "Something went wrong. Try again.";
    return null;
  }
  if (data.url) { location.href = data.url; return null; }
  return data;
}
${script}
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Never cache a sign-in page, and never let another site frame it (clickjacking).
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
    },
  });
}

// Text that came from the request (such as an app's name) must be escaped before it goes into HTML.
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function signInPage(): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom sales</h1>
<p class="muted">An app (such as Claude) wants to use your company's sales data. Sign in, or create an account.</p>
<form id="signin">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" minlength="10" required>
  <label for="name">Your name <span class="muted">(only when creating an account)</span></label>
  <input id="name" name="name" autocomplete="name">
  <div class="row">
    <button type="submit" name="mode" value="sign-in">Sign in</button>
    <button type="submit" name="mode" value="sign-up">Create account</button>
  </div>
</form>`,
    `document.getElementById("signin").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const email = form.get("email"), password = form.get("password");
  if (event.submitter.value === "sign-up") {
    const name = String(form.get("name") || "").trim() || String(email).split("@")[0];
    await post("/sign-up/email", { email, password, name });
  } else {
    await post("/sign-in/email", { email, password });
  }
});`,
  );
}

export function selectCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Which company is this connection for?</h1>
<p class="muted">You belong to more than one company. The app will only see this company's data.</p>
<form id="pick">
  <label for="company">Company</label>
  <select id="company" required></select>
  <button type="submit">Continue</button>
</form>`,
    `(async () => {
  // The signed-in person's companies (the session cookie says who they are).
  const res = await fetch("/api/auth/organization/list");
  const companies = res.ok ? await res.json() : [];
  const select = document.getElementById("company");
  for (const c of companies) select.add(new Option(c.name, c.id));
})();
document.getElementById("pick").addEventListener("submit", async (event) => {
  event.preventDefault();
  const organizationId = document.getElementById("company").value;
  // Make it the session's active company, then let the OAuth flow carry on.
  const ok = await fetch("/api/auth/organization/set-active", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ organizationId }),
  });
  if (!ok.ok) { document.getElementById("error").textContent = "Could not choose that company."; return; }
  await post("/oauth2/continue", { postLogin: true });
});`,
  );
}

// The link an admin passes on (invite_member). Better Auth decides who may accept: only someone
// signed in with the invited address, and only if that address is verified. This page asks and
// shows the answer. Names go in with textContent, so they can never become HTML.
export function invitationPage(): Response {
  return page(
    "Join a company",
    `<h1>Join a company</h1>
<div id="join" hidden>
  <p>You are invited to join <strong id="company"></strong> as <strong id="role"></strong>.</p>
  <button id="accept">Accept</button>
</div>
<form id="signin" hidden>
  <p class="muted">Sign in with the email address that was invited, or create an account with it.</p>
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" minlength="10" required>
  <label for="name">Your name <span class="muted">(only when creating an account)</span></label>
  <input id="name" name="name" autocomplete="name">
  <div class="row">
    <button type="submit" name="mode" value="sign-in">Sign in</button>
    <button type="submit" name="mode" value="sign-up">Create account</button>
  </div>
</form>
<p id="done" hidden>You have joined. In Claude, connect Stockroom sales and pick this company.</p>
<button id="other" hidden>Use another account</button>`,
    `const id = new URLSearchParams(location.search).get("id") || "";
const show = (name, on) => { document.getElementById(name).hidden = !on; };
const fail = (text) => { document.getElementById("error").textContent = text; };
async function load() {
  const res = await fetch("/api/auth/organization/get-invitation?id=" + encodeURIComponent(id));
  const data = await res.json().catch(() => ({}));
  show("signin", res.status === 401);
  show("join", res.ok);
  show("other", !res.ok && res.status !== 401);
  if (res.ok) {
    document.getElementById("company").textContent = data.organizationName;
    document.getElementById("role").textContent = data.role;
  } else if (res.status !== 401) fail(data.message || "This invitation can't be used.");
}
// Not post() above: that one carries on an app's sign-in, and there is no app here.
async function send(path, body) {
  fail("");
  const res = await fetch("/api/auth" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(data.message || "Something went wrong. Try again.");
  return res.ok;
}
document.getElementById("signin").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const email = form.get("email"), password = form.get("password");
  const name = String(form.get("name") || "").trim() || String(email).split("@")[0];
  const ok = event.submitter.value === "sign-up"
    ? await send("/sign-up/email", { email, password, name })
    : await send("/sign-in/email", { email, password });
  if (ok) load();
});
document.getElementById("accept").addEventListener("click", async () => {
  if (await send("/organization/accept-invitation", { invitationId: id })) { show("join", false); show("done", true); }
});
document.getElementById("other").addEventListener("click", async () => {
  if (await send("/sign-out", {})) load();
});
load();`,
  );
}

const isAppScope = (scope: string): scope is AppScope => (APP_SCOPES as readonly string[]).includes(scope);
const MEANING: Record<AppScope, string> = {
  [READ]: "Read your company's sales data (always needed)",
  [WRITE]: "Record orders, build reports and send events to other apps",
  [ADMIN]: "Manage people, settings, imports and policies. This works only while you are an admin",
};

export async function consentPage(request: Request, auth: Auth): Promise<Response> {
  const url = new URL(request.url);
  // Check the signature here too, before showing anything: a forged link gets nothing.
  const ctx = await auth.$context;
  if (!(await verifyOAuthQueryParams(url.search.slice(1), ctx.secret))) {
    return new Response("This sign-in link is invalid or has expired. Start connecting again from your app.", {
      status: 400,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  // Show the app's registered name, so the person knows who they are letting in.
  const clientId = url.searchParams.get("client_id") ?? "";
  let appName = "An app";
  try {
    const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers });
    if (client?.client_name) appName = client.client_name;
  } catch {
    // Not signed in, or an unknown client: keep the generic name. Better Auth still checks everything on Allow.
  }
  const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
  const signIn = scopes.filter((scope) => !isAppScope(scope));
  // Where the approval goes. A look-alike app can copy Claude's name, but not Claude's address.
  const redirect = url.searchParams.get("redirect_uri") ?? "";
  const destination = URL.canParse(redirect) ? new URL(redirect).host || redirect : "an unknown address";

  return page(
    "Allow access",
    `<h1>Allow ${escapeHtml(appName)} to use Stockroom sales?</h1>
<p>It will act as you, in the company you chose. You can leave out what it doesn't need.</p>
${scopes.filter(isAppScope).map((scope) => `<label class="choice"><input type="checkbox" value="${scope}" checked${scope === READ ? " disabled" : ""}> ${MEANING[scope]}</label>`).join("\n")}
<p>Your answer is sent to <strong>${escapeHtml(destination)}</strong>. If you don't know that address, press Deny.</p>
<p class="muted">For signing in: ${escapeHtml(signIn.join(", ")) || "nothing more"}</p>
<div class="row">
  <button id="allow">Allow</button>
  <button id="deny">Deny</button>
</div>`,
    `document.getElementById("allow").addEventListener("click", () => {
  const chosen = [...document.querySelectorAll(".choice input:checked")].map((box) => box.value);
  post("/oauth2/consent", { accept: true, scope: [...${JSON.stringify(signIn).replaceAll("<", "\\u003c")}, ...chosen].join(" ") });
});
document.getElementById("deny").addEventListener("click", () => post("/oauth2/consent", { accept: false }));`,
  );
}
