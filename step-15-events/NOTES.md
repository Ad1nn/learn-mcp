Live URL: https://learn-mcp-step-15.adanbutt239.workers.dev/mcp

# Step 15 notes: business events

## What changed from step 14

| Part | Where |
| --- | --- |
| The outbox table `sales_events` | `db/migrations/017_sales_events.sql` |
| The two events, and reading and saving them | `src/events.ts` |
| Sending: the queue, retries, signatures, the hourly check | `src/event-delivery.ts` |
| Which web addresses we may send to | `src/callback-url.ts` |
| The MCP methods `events/list`, `poll`, `subscribe`, `unsubscribe` | `src/event-protocol.ts` |
| Subscriptions and deliveries on their way | `src/user-state.ts` |
| The tool `list_recent_events` | `src/event-tools.ts` |
| Tests | `test/events.test.ts`, `test/callback-url.test.ts`, and additions to the earlier files |

## The path of an event

1. An order and its events are saved in one Neon transaction. If the order is rolled back, so are the events.
2. After that, the tool puts a small "there is something to send" message on a queue, and answers the user.
3. The queue's consumer reads the outbox, asks each member's `UserState` object who subscribed, and queues one delivery for each match.
4. Each delivery is sent by itself, up to five times over about 7 minutes. A slow app delays only its own events.
5. If step 2 fails, the event is still in the outbox. It goes out with the company's next order, or with a check that runs every hour.

## The events

- `order.created`: an order recorded with `create_order` or `submit_draft`. Bulk imports don't fire it, because they are past sales and one file can hold hundreds.
- `sales.threshold_reached`: a month's sales reached the company's monthly sales target, which was already in the playbook from step 10 (`update_company_playbook`). It fires once for each month and target, with the first order or import after the target is reached. Imported orders count. Only the current and the previous month can fire it. No target means no event.

## Decisions

- **Subscriptions live per person, in their `UserState` object.** The other choice was one object per company.
  - For: a subscription belongs to one person, and one person's secrets and addresses are never stored beside a colleague's.
  - Against: a company-wide event must ask every member's object. For companies of this size that is a few quick calls in the background. With thousands of members I would use an object per company.
- **"This target was already announced" lives in Neon, not in an object.** A UNIQUE rule in the outbox prevents a second announcement, in the same transaction as the order.
- **Poll and webhook, but no push.** Push holds a request open for each subscriber.
- **An event is delivered at least once.** After a lost answer the same event can arrive again, with the same `webhook-id` and `eventId`, so the app can ignore it.

## Tenant isolation and authority

- The company and the person come from the token. No event method accepts either.
- The outbox has row-level security like every sales table, and each query names the company as well.
- An event carries its company, and a `UserState` object refuses events of any other.
- Membership is checked again right before each delivery. Someone who was removed gets nothing more, and their app is told that access ended.

## Webhook safety

- Only `https`, a public host name, the standard port, and no redirects. IP addresses, `localhost` and names such as `.internal` are refused.
- Before every request the name is looked up, and every address behind it must be public.
- **What this doesn't cover:** `fetch` looks the name up a second time, and a Worker can't tell it which address to use. A name that changes in that instant would get past the check.
- A new address must repeat a random word before it gets any event. Its answers are never shown to the caller.
- Every message is signed with the secret the app chose (Standard Webhooks).

## Client support (checked 2026-12-29)

- The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists Events for Claude Code in the terminal (poll and push). It lists none for claude.ai and Claude Desktop, so there I use `list_recent_events`.
- ChatGPT is listed with webhooks. Its documentation follows an older draft of the extension (a different capability name and error code). I built the current standard, so it may not connect as it is.

## Different from the bootcamp's standard set-up

- The second free Cloudflare account, as in steps 11 to 14. This step uses its last two Hyperdrive configs.
- `compatibility_date` is 2026-12-22, the newest date the installed local runtime supports.
- The extension wants the `Mcp-Name` header to match the event's name. The server doesn't check this, and always uses the name in the message.

## A bug the tests found

When five orders of one company arrived at once, two failed. While an order is saved, the company's other orders wait, for at most 5 seconds each. My first version saved the two events with two extra queries, so every order made the others wait longer. Both events are now saved with one query (`recordEvents` in `src/events.ts`).

## Test results

On 2026-12-29, before the deploy:

| Tests | Result |
| --- | --- |
| Everything, in one run on a Postgres on my computer | 390 of 390, in under 10 minutes |
| `npm run test:neon`: the main company-isolation tests, on the real Neon test databases | 6 of 6 |

- Earlier runs on Neon lost their connection again and again, so the full run moved to a local Postgres of the same version (18.7). The short check on Neon stays, before each deploy.
- Besides the bug above, two tests were wrong themselves: one list didn't know the new tool, and one compared two readings while an event was being sent in between.

## Live test

On 2026-12-30 at 00:09 (Karachi time), in my own company with the demo sales. I set the target to 21,000 and recorded one order of 620 in a Claude chat, which brought December from 20,490 to 21,110:

| Where | Result |
| --- | --- |
| Outbox in Neon | One `order.created` (SO-1118) and one `sales.threshold_reached`, both handed to the queue 4 seconds later |
| Claude Code 2.1.358 in Ubuntu, subscribed to both | Both arrived by themselves within about a minute, and it offered the sales by product or a report (`claude-code.png`) |
| Claude chat, "What happened lately?" | `list_recent_events` showed both events (`claude.png`) |

Claude Code gets its events by polling. Webhook delivery was only tested in the automatic tests, not with a real app.

To receive events in Claude Code: add the server with `claude mcp add`, start it with `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude`, and ask it to subscribe to both events.

## How to trigger each event

1. Say: "Record an order: 1 of [product] for [customer]." This fires `order.created`.
2. Say: "Set our monthly sales target to [a little more than this month's sales]." Then record an order that brings the month over it. This fires `sales.threshold_reached`.
3. Say: "What happened lately?" Claude calls `list_recent_events` and shows both.
4. Say: "Show me that month by product", or "Build the report for that month". This is the example flow: from the event to the chart, or to a report that runs as a task.

## ChatGPT

Not tested: I have no paid ChatGPT plan.


## Practice questions

Practice:

1. B
2. A
3. D
4. D
5. B
6. A
7. D
8. C
9. C
10. D

score: 8/10


## Reflection

- What I learned:About events in MCP server 
- What was hard, and how I got past it:testing the step 15 with neon server , used local database using postgres and pgvector later checked few on neon
- What I will learn next on my own:read about edge cases in events 
