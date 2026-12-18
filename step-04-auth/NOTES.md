Live URL: https://learn-mcp-step-04.ad1nn.workers.dev/mcp

# Step 04 notes: sign-in with Better Auth and D1

## How signing in works (my plain-English map)

1. **Claude calls `/mcp` with no token.** The server answers **401**, and its `WWW-Authenticate` header points to `/.well-known/oauth-protected-resource`.
2. **Claude reads that document.** It says "this server is `<url>/mcp`, and its sign-in server is `<url>/api/auth`". Claude then reads the sign-in server's own document (`/.well-known/oauth-authorization-server/api/auth`) to find the authorize and token addresses.
3. **Claude identifies itself.** Its `client_id` is a URL to a JSON file about itself (a Client ID Metadata Document), which our server fetches. Older apps can register instead (Dynamic Client Registration, kept only as a fallback).
4. **The browser opens `/sign-in`.** I sign in, or create an account. A brand-new account gets its own personal company, with me as its **admin**.
5. **If I belong to more than one company**, `/select-company` asks which one this connection is for.
6. **`/consent` asks "Allow Claude?"** When I press Allow, Better Auth sends the browser back to Claude with a one-time code.
7. **Claude swaps the code for an access token.** The token is a signed JWT that says who I am (`sub`), which company I chose (`org_id`), and that it is meant only for this server's `/mcp` (`aud`).
8. **Every `/mcp` call carries the token.** The server checks the signature, issuer, expiry and audience. Then it looks up my **current** role in that company in D1, on every request. So if an admin removes me, I'm cut off on my very next call.
9. **The tools never take a user or company ID as input.** My notes live under `org:<orgId>:user:<userId>:note:<noteId>` in KV, built from the token. Another user can't list, read or delete them, even if they know a note's ID.

## Where things are

- `src/auth.ts`: Better Auth config: D1, `mcp()`, `cimd()`, `jwt()`, organizations, and the personal company on first sign-in
- `src/pages.ts`: the sign-in, choose-company and consent pages
- `src/identity.ts`: turns a verified token into `{ userId, orgId, role }`
- `src/cimd-fetch.ts`: fetches an app's Client ID Metadata Document (https only, no redirects)
- `migrations/0001_better_auth.sql`: Better Auth's tables, made with `npx auth generate --config scripts/auth-schema.ts`

## Resources for this step

- KV namespace `learn-mcp-step-04-notes`: `e2b3495018c149bebcb45a2bbfefe708`
- D1 database `learn-mcp-step-04-auth`: `4eb5e66f-d935-45a7-b4eb-6d02d52b78fa` (migration applied locally and remotely)

## Testing in clients

- Claude (claude.ai / Claude Desktop): _to do after deploy, with a screenshot saved as `claude.png`_
- ChatGPT: **skipped.** I can't use ChatGPT's developer mode (custom MCP servers), so there is no `chatgpt.png` for this step.

## Project defence (milestone 1)

Video link: _to add_

## Practice questions

Practice:

1. D '
2. C
3. D
4. B '
5. B
6. C
7. C '
8. D
9. C
10. D '

Score: 6/10. What I got wrong and why: 3  out of my 4 incorrect answers were related to authentication so i got to work on understanding the concepts in authentication and authorization better 

## Reflection

- **What I learned:I got to learn about Authentication specificallt role based authentication in mcp servers 
- **What was hard, and how I got past it: I find it hard to understand the underlying concepts in authtication using better auth
- **What I will learn next on my own: i have to learn about Authentication in detail specifically how better auth works 
