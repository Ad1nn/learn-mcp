// Gets an access token for the checks against the live server, the way any desktop app does it:
// you sign in and press Allow in your own browser. This script never sees your password.
//
//   npm run on -- production sign-in first     your first test user
//   npm run on -- production sign-in second    your second test user, in a private window
//
// It asks for sales:read only, so a token taken from .env could read and change nothing. It lasts
// an hour, is saved in .env (never committed) and is never printed.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { saveToEnvFile } from "./database-url.ts";
import { liveUrl, PEOPLE, type Person } from "./live-mcp.ts";

const person = process.argv[2] as Person;
if (!(person in PEOPLE)) {
  console.error("Usage: npm run on -- production sign-in first | second");
  process.exit(1);
}
const resource = liveUrl();
const auth = `${new URL(resource).origin}/api/auth/oauth2`;

const server = createServer();
await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;

const registered = await fetch(`${auth}/register`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_name: "Stockroom checks (this computer)", application_type: "native", redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"],
  }),
});
if (!registered.ok) throw new Error(`Registering answered ${registered.status}`);
const { client_id: clientId } = (await registered.json()) as { client_id: string };

const verifier = randomBytes(32).toString("base64url");
const state = randomBytes(16).toString("base64url");
const query = new URLSearchParams({
  response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "openid sales:read", state, resource,
  code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
});
console.log(`Open this address, sign in as your ${person} test user and press Allow. Waiting for 20 minutes.\n\n${auth}/authorize?${query}\n`);

const code = await new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Nobody signed in within 20 minutes.")), 1_200_000);
  server.on("request", (request, response) => {
    const url = new URL(request.url ?? "/", redirectUri);
    if (url.pathname !== "/callback") return void response.writeHead(404).end();
    const given = url.searchParams.get("code");
    // The state shows that this answer belongs to the sign-in we started.
    const ok = given !== null && url.searchParams.get("state") === state;
    response.writeHead(ok ? 200 : 400, { "Content-Type": "text/plain", Connection: "close" }).end(ok ? "Done. You can close this tab." : "This sign-in did not work.");
    clearTimeout(timer);
    if (ok) resolve(given);
    else reject(new Error("The sign-in was refused, or did not belong to this run."));
  });
}).finally(() => server.close());

const answer = await fetch(`${auth}/token`, {
  method: "POST",
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier, resource }),
});
if (!answer.ok) throw new Error(`The token request answered ${answer.status}`);
saveToEnvFile(PEOPLE[person], ((await answer.json()) as { access_token: string }).access_token);
console.log(`Saved as ${PEOPLE[person]}. It works for one hour.`);
