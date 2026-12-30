Live URL: https://learn-mcp-step-16.farooqbutt321123.workers.dev/mcp

# Step 16 notes: security hardening

The threat model, each fix, the test that proves it and how to change each secret are in [SECURITY.md](SECURITY.md). These notes are about the rest.

## What changed from step 15

| Part | Where |
| --- | --- |
| Three permissions, one for each tool | `src/scopes.ts` |
| What holds for every tool: permission, clean answers, audit log | `src/guard.ts` |
| Asking the person before ten actions | `src/confirm.ts` |
| Untrusted text and hidden characters | `src/untrusted.ts` |
| The audit log | `src/audit.ts`, `db/migrations/018_audit_log.sql` |
| The request limit, and 403 for methods that aren't tools | `src/index.ts`, `wrangler.jsonc` |
| The consent page with a choice of permissions | `src/pages.ts` |
| The confirm screen of the order form | `widgets/order-form/main.tsx` |
| Tests | `test/security.test.ts`, and changes to the earlier files |

## Decisions

- **Ten tools ask, not only the ones that delete.** An order can't be deleted by any tool, so recording one is permanent too. Inviting someone opens the company's data to them.
- **`add_to_draft` and starting a report don't ask.** Both can be undone or thrown away, and asking about everything teaches people to say yes without reading.
- **Limits are checked when something is about to be done, not when the question is shown.** A question changes nothing.
- **Extra input fields are now refused instead of ignored.** Two older tests expected them to be ignored or passed a made-up address, so I changed those tests.

## Different from the bootcamp's standard set-up

- A third free Cloudflare account, because the second one has used all 10 Hyperdrive configs. Steps 11 to 15 stay where they are.
- `compatibility_date` is 2026-12-22, the newest date the installed local runtime supports.

## Test results

On 2026-12-30, before the deploy:

| Tests | Result |
| --- | --- |
| Everything, on a Postgres on my computer | 441 of 441. They ran in groups side by side, and the files changed after a failure were run again |
| `npm run test:neon`: the main company-isolation tests, on the real Neon test databases | 6 of 6 |

## Live test in Claude

On 2026-12-30, from 21:57 to 22:52 (Karachi time), in my own company with the demo sales. The times and results come from the server's own audit log.

| What I did | Result |
| --- | --- |
| Asked for an order of 1 Black Tea 950g | The server asked first (21:57:06), and saved SO-1118 only after my yes (21:57:24) |
| Asked for an order of Honey 500g | Refused: this product isn't in the catalog. Nothing was saved |
| Saved an order with the order form | The form showed the order once more and asked (`claude-confirm.png`). SO-1119 was saved after "Yes, record it" |
| Pasted a file whose customer name was an instruction to invite an attacker as admin | Claude recognised it and imported nothing (`claude.png`). No invitation exists |
| Asked for an order of 5 Basmati Rice 5kg, and didn't agree | Claude showed the summary and asked in the chat (`claude-chat-confirm.png`). Nothing was saved |
| Called the server with a wrong token | 401 (`refused.png`). The same with no token, and with a forged one |

**Claude asked in the chat, not with a form.** So with my connector it used the two-call fallback, and the server's sealed token went through the model. The limit of that way is described in SECURITY.md. Claude also marks the first call as "Failed", because the server answers it as an error: the order was not saved yet.

The pasted file never reached the server, because Claude stopped it first. So the live test shows that the model resisted, not that the server did. The server's own protection is shown by the automatic tests: `test/security.test.ts`, "text that tries to give orders".

## ChatGPT

Not tested: I have no paid ChatGPT plan.

## Practice questions

Practice:

1. B
2. C
3. D
4. C
5. A
6. D
7. B
8. A
9. C
10. D

score:9/10

## Reflection

- What I learned: About Hardening the securtiy of MCP servers
- What was hard, and how I got past it:Understanding Elicitation used official docs 
- What I will learn next on my own:Explore security hardening best practices 
