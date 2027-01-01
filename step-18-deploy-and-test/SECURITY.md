# Security of the Stockroom sales server

This is the threat model of the server, written in step 16. The first part was written before any code changed. The table under "Risks, fixes and proof" was filled in afterwards.

## What we protect

1. **Each company's data**: orders, customers, prices, policies, playbook, reports. The worst outcome is one company seeing or changing another's.
2. **The right to act**: recording orders, importing files, publishing reports, inviting and removing people.
3. **Accounts and secrets**: passwords, access and refresh tokens, the signing keys, the database password, webhook secrets.
4. **Trust in the records**: who did what must be findable afterwards.
5. **Our costs and availability**: Workers AI, Neon and Cloudflare all have limits that a flood can use up.

## Who might attack

| Attacker | What they have |
| --- | --- |
| An outsider | The public web address, nothing else |
| Someone whose text ends up in our data | A line in a CSV file, a customer or product name, a display name, a policy text. No account needed |
| A user of another company | A real account and a real token, for their own company |
| A colleague with too few rights, or one just removed or demoted | A real token, and maybe work already running in the background |
| Another app or service | A real token that was issued for something else, or a stolen one |
| The model itself, when it is misled | Every tool the user has, called with the user's rights |

## Ways in

- `/mcp`: 26 tools, the skills and widget resources, the methods `tasks/*` and `events/*`.
- `/api/auth/*` and `/.well-known/*`: sign-in, app registration, tokens.
- The pages `/sign-in`, `/select-company`, `/consent` and `/invitation`.
- Work that starts without a request: two queues with their dead-letter queues, the report Workflow, the hourly event check.
- Two ways out: webhooks to an address the user chose, and fetching an app's Client ID Metadata Document.

There are no prompts. No tool takes SQL, a company ID or a user ID.

## Risks, most serious first

| # | Risk | State before this step |
| --- | --- | --- |
| 1 | One company reaches another's data (guessed IDs, an injected company name, a shared cache or pooled connection) | Handled since steps 6 and 7. Kept, and tested again with the new parts |
| 2 | Text in the data tells the model to do something, and it does | Texts are marked as untrusted, but a misled model could still call a write tool |
| 3 | A destructive or permanent action runs without the user wanting it, or an approval is reused, changed or taken over by someone else | Only the tool descriptions ask the model to be careful |
| 4 | Work in the background goes on for someone who was removed or demoted | Imports, publishing and events check again. A report was still built for a removed person |
| 5 | A token for another service, an expired one or an edited one is accepted, or ours is passed on | Signature, issuer, audience and expiry are checked. The token was still handed to the tools' context, where a mistake could forward it |
| 6 | An app gets more rights than it needs | One kind of token opened every tool the person's role allows |
| 7 | A person is tricked on the consent page | Signed links and no framing. The page didn't show where the approval is sent |
| 8 | A secret or personal data ends up in logs, errors, tool results or git | Logs hold only error codes. There was no plan for changing a leaked secret |
| 9 | Malformed or oversized input breaks something or costs a lot | Strict on tools that write. Tools that read silently ignored unknown fields |
| 10 | A flood of calls uses up our limits | 20 writes a minute per person. No limit on reading |
| 11 | A webhook makes our server call an internal address (SSRF) | Handled in step 15 |
| 12 | Nobody can find out afterwards who did what | No record of tool calls |

## Risks, fixes and proof

The tests are in `test/`. "Security" means `security.test.ts`. Run them all with `npm test`.

| # | Fix | Test that proves it |
| --- | --- | --- |
| 1 | The company comes only from the verified token. Row-level security is forced on every business table, now including `audit_log`. Unknown input fields, such as `orgId`, are refused by every tool. Skills are marked `private`, so no shared cache keeps them, and our own cache names start with the company | `tenant-isolation.test.ts` (including planted bugs that must be found) and `tenancy/cross-tenant.test.ts`: guessed IDs, reused connections, caches. Security, "refuses a token whose company was edited" and "refuses an unknown field on a tool that reads" |
| 2 | Texts are marked as untrusted, names are put on one line, and hidden characters are removed from every answer (`src/untrusted.ts`). That only helps the model. What stops the damage is fix 3: a misled model gets a question for the user, not a result | Security, "text that tries to give orders". `widgets.test.ts`: page code in a name stays text |
| 3 | Ten tools ask first (`src/confirm.ts`). An approval is sealed, tied to one exact action, valid for 5 minutes, and works once | Security, "confirmations in an app with forms" and "without forms": missing, changed, too old, other arguments, other tool, a colleague, another company, used twice, used three times at once, declined, wrong word, a price or draft that changed meanwhile |
| 4 | Every piece of background work reads the person's membership and role from the sign-in database right before it writes, sends or publishes. New: a report stops if the person who started it was removed | `imports.test.ts`: removed and demoted mid-import. `reports.test.ts`: approver demoted, approver removed, starter removed. `tasks.test.ts` and `events.test.ts`: removed while waiting. Security, "someone removed while their report is built gets no report" |
| 5 | Signature, issuer, audience and expiry are checked on every request. The token is then dropped: tools get an empty one, so they can't forward it | Security, "tokens": wrong service, wrong issuer, expired, edited, no permission to read |
| 6 | Three permissions, one for each tool (`src/scopes.ts`). A tool without one can't be registered | Security, "permissions of the app" |
| 7 | The consent page explains each permission, lets the person leave out two of them, and shows the address the approval is sent to | Security, "the consent page" and "the person can leave permissions out" |
| 8 | Error messages and logs hold codes and request IDs only. How to change each secret is written below | Security, "secrets" |
| 9 | Every tool refuses unknown fields. Names have a length limit and may not hold control characters | Security, "input". `csv.test.ts` and `imports.test.ts` for files |
| 10 | 300 requests a minute for each person, and as before exactly 20 writes | Security, "the request limit". `drafts.test.ts`, "the rate limit" |
| 11 | Unchanged from step 15 | `callback-url.test.ts`, `events.test.ts` |
| 12 | The table `audit_log`: person, app, tool, time, result and duration, for each tool call and for background writes. The server can add lines, and can't read, change or delete them | Security, "the audit log" |

## Permissions: what the SDK checks, and what we check

- **`requireScopes` (SDK) asks: may this APP use this tool?** It compares the tool's permission with the ones in the token, and answers 403 with the missing one. It knows nothing about companies or roles.
- **`refuseUnlessAdmin` (ours) asks: is this PERSON an admin now?** It reads the role from the sign-in database on every call. A token lives for an hour, so a role inside it could be out of date.
- Both must agree. An admin with a read-only app can only read. A member who gives an app `company:admin` still isn't an admin.
- `tasks/update`, `tasks/cancel` and `events/subscribe` aren't tools, so the SDK's check doesn't cover them. `index.ts` and `needScope` do.

## Confirmations: what is sealed

The codec of the SDK signs the state with HMAC and checks its age. It binds only what our `bind` function returns, which is this list:

1. `form` or `token`, so that a form's state can't be passed on as a chat token
2. the company
3. the person
4. the tool
5. the arguments
6. the text the person read, with its names, prices and totals

If any of them differs on the second call, the signature doesn't fit. The codec does not stop a second use, so the person's `UserState` object remembers which approvals were used.

**Limit of the fallback.** In an app without forms, the model carries the token. The server can prove that nothing changed between the two calls, but not that a person said yes. A model that was fully misled could send the token back by itself. The app's own "allow this tool?" question, which our `destructiveHint` asks for, is what remains there.

## Background work without a person

The hourly event check runs as `service:event-sweep`. It can only put waiting events on the queue. It has no membership in any company, so no tool or import would accept it. The audit log shows its name.

## Changing a secret

After a leak, change the secret first and look for the cause afterwards. Never paste the new value into a chat or a file that git keeps.

| Secret | Where it is | How to change it | What people notice |
| --- | --- | --- | --- |
| `CONFIRMATION_SECRET` | Cloudflare secret, `.dev.vars` | `npx cf workers secrets update CONFIRMATION_SECRET --worker <name>` with a new random value of at least 32 bytes | Open questions must be asked again |
| `BETTER_AUTH_SECRET` | Cloudflare secret, `.dev.vars` | Put a new value the same way. Then empty the D1 tables `jwks` and `session`: the signing keys are encrypted with the old secret, so the server can't read them any more, and makes a new one | Everyone signs in again, and apps get a new token |
| Token signing key | D1, table `jwks`, encrypted | Empty the table. The server makes a new key at the next token | Apps refresh their token |
| Database password of `sales_connector` | Hyperdrive configs, `.env` | `npm run db:connector-password` sets a new one. Then update both Hyperdrive configs with it | Errors for the short time between the two |
| Owner's password of Neon | `.env` only, never in the Worker | Reset it in the Neon console, then update `.env` | Nothing |
| `WORKERS_AI_API_TOKEN` | `.env` only | Delete it in the Cloudflare dashboard and make a new one | Nothing |
| Cloudflare login (`cf`) | This computer | `npx cf auth logout`, and remove the session in the Cloudflare dashboard | Nothing |
| Webhook secrets | The person's `UserState` object | The app chooses a new one when it renews its subscription. Both work for 10 minutes | Nothing |
| A person's access | D1 | Remove the member: it works on their next call, though their token is still valid | That person is out |

## What is still open

- The fallback without forms, described above. It matters in practice: in my live test on 2026-12-30, Claude used the fallback and not a form.
- A webhook address is looked up twice, and could change in between (step 15's NOTES.md).
- The request limit counts per Cloudflare location and not exactly.
- If Neon can't be reached, the audit line goes to Cloudflare's log instead, which is kept for only a few days on the free plan.
- The audit log has no reading tool and no end date yet. The owner reads it in Neon.
