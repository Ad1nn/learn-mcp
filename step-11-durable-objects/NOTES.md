Live URL: https://learn-mcp-step-11.adanbutt239.workers.dev/mcp

# Step 11 notes: a small notebook for each user

## What changed from step 10

| Part | Where |
| --- | --- |
| The `UserState` Durable Object: draft order, rate limit, alarm | `src/user-state.ts`, `wrangler.jsonc` |
| The tools `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` | `src/draft-tools.ts` |
| Saving a draft as an order, once | `src/orders.ts`, `db/migrations/013_order_draft_id.sql` |
| The rate limit at the start of all nine write tools | `refuseIfTooManyWrites` in `src/user-state.ts` |
| Tests | `test/user-state.test.ts`, `test/drafts.test.ts`, and additions to the earlier files |

## Where each kind of data lives

| Data | Where | Why |
| --- | --- | --- |
| Orders, customers, products | Neon | Business records, searched and reported on across users |
| Draft order, times of recent write calls | The user's Durable Object | Small, for one person, and must be exact |
| Copy of the company settings | KV | Read often |
| Sign-in data | D1 | Better Auth's own tables |

The `/mcp` handler still keeps nothing between requests. The old `McpAgent` pattern had one Durable Object per MCP session, so its state ended with the connection. Here the object belongs to a verified person in a company, so a draft is still there in a new chat.

## Decisions

- **The object's name comes from the token:** `org:<orgId>:user:<userId>`. No tool takes a company or a user as input.
- **Rate limit:** at most 20 write calls per user per company in any 60 seconds, not per clock minute. Refused calls don't count. If the count can't be checked, the write is refused.
- **One draft can't become two orders.** The order is saved in Neon first, and the draft is emptied after that. The draft's ID is stored with the order, so a retry finds the order that is already there. While the result is unknown, the draft is locked.
- **Nothing in the object talks to Neon.** While it waited, other calls could slip in, and slow work would hold them up.
- **Prices aren't in the draft.** They are looked up when it is shown, and again when it is submitted.
- **Clean-up:** each change sets the alarm to 24 hours later. When no requests arrive the object sleeps, and the alarm wakes it to delete the draft.
- **Not possible yet:** lowering a quantity or taking one product off. The user clears the draft and adds the rest again.

## Different from the bootcamp's standard set-up

- A second free Cloudflare account from this step on, because the first has room for only one more Hyperdrive config and step 11 needs two. Steps 01 to 10 stay on the first account.
- A new Neon project for the shared database, because the old project is at its limit of 10 branches. The migrations build it from nothing.

## Tenant isolation

- Every object is named from the company and the user, never from tool input.
- The same user in two companies gets two objects (tested on the object, and through the real tools with one person in two companies).
- The four new tools are in the cross-company tests.

## Test results

On 2026-12-28, on the two Neon test branches, run file by file. Every test passed in the last run of its file:

| Tests | Result |
| --- | --- |
| The `UserState` object: 50 calls at once let exactly 20 through, the alarm, one object per person per company | 14 of 14 |
| Drafts and the rate limit through the real tools | 7 of 7 |
| Company isolation in the shared database | 33 of 33 |
| Cross-company | 46 of 46 |
| Orders, sign-in, widgets, names, sales, search and skills | all passed |

Several files needed reruns. Once my PC lost its internet connection in the middle, and once an order ran into the database's 5-second limit. Two of the older tests needed a change: the settings cache test now starts with fresh entries, and the isolation tests got checks for the new draft tools.

## Prompts to try

1. Start an order for Karachi Foods: 10 Basmati Rice 5kg.
2. Also add 5 Black Tea 950g.
3. In a new chat: what is on my draft order?
4. Submit it.
5. What is on my draft now? (Nothing)
6. The rate limit: Call add_to_draft 35 separate times, one unit of White Sugar 5kg each, as fast as you can and without stopping to comment. Then tell me what the server said. (After 20 calls in a minute: "Rate limit reached", with the seconds to wait)
7. Clear my draft. (After waiting)

## ChatGPT

Not tested: I have no paid ChatGPT plan.

## Practice questions

1. A
2. C
3. A
4. C
5. B
6. B
7. A
8. B
9. C
10. C

SCORE : 8/10

## Reflection

- What I learned: understand the concept of durable objects 
- What was hard, and how I got past it: understanding the durable objects learnt it using ai 
- What I will learn next on my own:will learn more about cloudflare
