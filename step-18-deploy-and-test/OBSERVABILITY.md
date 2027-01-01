# When something breaks: where to look

The server tells its operators three things: **logs** (what happened), **traces** (what a request waited for) and the **audit log** (who did what, for the company). All commands run in this folder.

## Where things are

| What | Where | Good for |
| --- | --- | --- |
| Live logs | `npx cf observability tail --worker learn-mcp-step-18` (staging: `learn-mcp-step-18-staging`) | Watching while you try something |
| Kept logs | Cloudflare dashboard: Workers & Pages, `learn-mcp-step-18`, **Observability** | Finding a call from earlier, and counting by field |
| Traces | Same page, **Traces** | Seeing which part of a request was slow |
| Requests, errors, CPU time | Same Worker, **Metrics** | Is it one call, or all of them? |
| Queues and Workflow runs | Dashboard, **Queues** and **Workflows** | Waiting messages, dead letters, the step a report stopped at |
| Audit log | Table `audit_log` in the company's own Neon database, as the owner | Who did what. The server can write it and can't read it |

## The log lines

Every line is one JSON object. `kind` says what it is about:

| `kind` | When | Fields besides `requestId` |
| --- | --- | --- |
| `tool_call` | Once for each tool call | `tool`, `orgId`, `userId`, `app`, `result`, `errorType`, `durationMs` |
| `queue_message` | Once for each message a consumer handled | `name`, `orgId`, `userId`, `queue`, `attempt`, `outcome`, `durationMs` |
| `workflow_step` | Once for each try of a report step | `name`, `orgId`, `userId`, `outcome`, `durationMs` |
| `request_refused` | Someone was no longer a member (403), or sent too much (429) | `status`, `reason` |
| `problem` | Something went wrong on our side | `what`, `errorType`, and what helps to find it |

`result` of a tool call is one of:

- `ok`: it worked.
- `asked`: the person must confirm first, and nothing was done.
- `refused`: something the person or the model can fix, such as a customer that doesn't exist.
- `failed`: our side broke. **This is the one to watch.** The tool still answered politely, so the user saw "try again in a few seconds".

`errorType` is only the error's code or class. Common ones: `ECONNREFUSED` or `57P01` (the database is unreachable or restarting), `42501` (row-level security or a missing right), `23505` (duplicate), `57014` (a query took too long).

**What is never in a line or a span:** arguments, answers, names, emails, amounts, tokens, or the text of an error. `test/observe.test.ts` checks that. User and company IDs are there, because without them no report from a user could be looked up.

## Following one request

`requestId` is made at the front door and travels with the work. A queue message or a Workflow run carries the ID of the request that caused it. So: find the `tool_call` line, copy its `requestId`, and search for it. You get the import's messages or the report's steps as well, also when they ran minutes later.

Work started by the hourly check has its own ID and a `userId` that starts with `service:`.

## The spans

Inside a request's trace:

- `tool <name>`: the whole tool call.
- `db.transaction`, and in it `db.connect`: a slow `db.connect` means Neon is waking up, a slow rest means the query.
- `queue.send`, `workflow.create`, `workflow.status`, `workflow.send_event`: handing work on.
- `queue_message <name>` and `workflow_step <name>`: the background work, each in the trace of its own run. Use `requestId` to connect them.

A Worker's clock only moves when it waits for something. A span of 0 ms means "no waiting", not "nothing happened".

## What to do when...

| You notice | Look at | Likely cause |
| --- | --- | --- |
| "The sales database could not answer just now" | `tool_call` lines with `result: failed`, then `errorType` | Neon is down or waking up, or the Hyperdrive password is old |
| Everyone gets 401 | The `BETTER_AUTH_SECRET` part of [SECURITY.md](SECURITY.md) | The secret changed and the old signing keys are still there |
| One person gets 403 | `request_refused` lines | They were removed from the company |
| One person gets 429 | `request_refused` with 429 | An app calls in a loop |
| An import stays on "running" | `queue_message` lines named `import.save_rows`, then the dead-letter queue | `outcome: retry` several times, then `gave_up` |
| A report stops | The run in **Workflows**, then `workflow_step` lines | The step that failed, with its `errorType` |
| Webhooks don't arrive | `problem` lines "An event message failed", field `reason` | The receiving app is down or refuses |
| A tool is slow | A trace: `db.connect` or the rest of `db.transaction` | A sleeping database, or a query without an index |
| Claude picks the wrong tool | Nothing here: the server did what it was asked | The descriptions. Run the [evals](evals/README.md) |

## Limits

- Cloudflare keeps logs and traces only for some days, depending on the plan. The audit log stays.
- Everything is recorded now (`headSamplingRate: 1` in `cloudflare.config.ts`). With real traffic, keep a part of the traces.
- Nobody is woken up. There is no alert yet when `failed` rises.
