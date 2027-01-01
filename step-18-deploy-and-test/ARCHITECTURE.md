# Architecture of the Stockroom sales server

Coding agents write most of this code, and nobody reads every line of every change. So the shape of the server is fixed here: a few boundaries that every change must respect. If they hold, a mistake inside one file can't open one company's data to another.

`scripts/check-architecture.sh` checks what a text search can check. GitHub runs it on every push (`.github/workflows/step-18-release.yml`), and a crossing fails the push.

## Where things live

| Part | Files | Job |
| --- | --- | --- |
| Front door | `src/index.ts`, `src/pages.ts` | Checks the token, the membership and the request limit, then hands the request on |
| Identity | `src/auth.ts`, `src/tenant.ts`, `src/members.ts` | Who is calling, for which company, with which role |
| Database | `src/db.ts` | Opens connections, starts transactions, sets the company |
| Every tool call | `src/guard.ts`, `src/audit.ts`, `src/observe.ts`, `src/untrusted.ts` | Scope check, audit log, logs and traces, clean answers |
| Tools | `src/*-tools.ts`, `src/report-tasks.ts`, `src/skills.ts`, `src/widgets.ts`, `src/event-protocol.ts` | What an app can call and read |
| Business logic | `src/sales.ts`, `src/orders.ts`, `src/reports.ts`, `src/policies.ts` and others | Queries that run inside a transaction somebody gave them |
| State and background work | `src/user-state.ts`, `src/imports.ts`, `src/event-delivery.ts`, `src/report-workflow.ts` | Durable Object, queues, Workflow |
| Widgets | `widgets/` | React pages that run in the user's app |

## The five rules

Adan agreed to these rules on 31 December 2026.

1. **Only `src/db.ts` opens the database and sets the company.** Only it imports `pg`, reads a Hyperdrive address, starts a transaction or sets `app.tenant_id`. Everything else calls `forTenant`, which does all of it in the right order. *Why:* row-level security protects a query only if the company was set first. One place can be read and tested, thirty can't.
2. **Tools, resources and widgets never use the database driver.** They call functions that get an open transaction. Widgets take only `src/widget-data.ts` from the server's code, which holds the shapes of the data. *Why:* a tool with its own connection would skip rule 1, and a widget runs on somebody else's computer.
3. **Only `src/tenant.ts` builds KV keys and Durable Object names.** `src/settings.ts` is the only user of the KV store and `src/user-state.ts` the only one that opens a Durable Object, both with those names. *Why:* these stores have no row-level security. The name is the only wall between two companies.
4. **Only `src/auth.ts` and `src/confirm.ts` read secrets**, each its own one. Database addresses belong to rule 1. *Why:* a secret that few files can see is hard to log by accident and easy to replace.
5. **No tool, resource or method accepts a company or user ID as input.** They come from the checked token. *Why:* the model fills in the inputs, and a model can be talked into another company's ID.

### What the check allows on purpose

- `import type { Client } from "pg"` is allowed everywhere. It names the type of the transaction a function is given, and disappears when the code is built.
- `src/policies.ts` calls `set_config` for a search setting. The rule is about `app.tenant_id`.
- `src/tenant.ts` describes an object with `orgId` and `userId`: the envelope of our own background messages. No app can write one.
- `scripts/` and `test/` are not covered. Scripts run by hand with the owner's address, and the tests plant mistakes on purpose.

### What the check can't catch

It reads text, not meaning. The list is at the top of the script. The most important gap: a query that forgets its company looks fine to it. Row-level security stops that one, and `test/tenant-isolation.test.ts` proves that it does.

## Changing a rule

Never change a rule and the code it governs in the same commit. First change the rule here and in the script, say why, and have a person agree. Then change the code. Otherwise whoever crosses a boundary could simply move it.

After changing the script, run `bash scripts/check-architecture.test.sh`. It plants 19 crossings in a throwaway copy of the code and expects every one to be caught.
