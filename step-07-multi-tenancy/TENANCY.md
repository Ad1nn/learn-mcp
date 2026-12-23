# Tenancy: how this server keeps companies apart

A **tenant** is a customer company. This server serves many of them from one deployment. Stockroom has many small distributors on a shared plan, and one large retailer that insists on its own database.

## The decision

- **Most companies share one Neon database.** Every row carries `org_id`, and row-level security (RLS) hides other companies' rows.
- **An enterprise company gets its own Neon project**, with the same tables, the same migrations and the same row-level security.
- **We don't use a schema per company.**

## The three models compared

| | Shared tables with RLS | A schema per company | A database or Neon project per company |
| --- | --- | --- | --- |
| **Isolation** | By a rule in Postgres. One wrong policy or role could leak | By schema name. One wrong `search_path` could leak | Separate databases. A query can't reach the other one |
| **Cost** | Lowest: one database for everyone | Nearly the same as shared | One project each. Neon's sleep when idle, but each one adds work |
| **Migrations** | Run once | Run once per schema | Run once per database, so they need a script |
| **Noisy neighbours** | Everyone shares the same compute | The same problem | None in the database: a project has its own compute |
| **Backups** | Restoring one company means picking its rows out | Awkward to restore one company | Restore one company without touching the others |
| **Compliance** | Hard to satisfy "our data must be stored separately" | Rarely enough | Can meet it, also in a chosen region |

**Why shared by default:** small companies pay little, and one database keeps cost and migrations simple.

**Why a separate project for enterprise:** the retailer requires it, and it pays for the extra work. Neon recommends a project per customer when full isolation, a region or separate restores matter.

**Why not a schema per company:** it has the migration work of many databases without their isolation. Neon's guide advises against it for most products.

Source: [Neon's multitenancy guide](https://neon.com/docs/guides/multitenancy) and the book's lesson [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/).

## One tenant context per request

`src/tenant.ts` works this out once, at the start of every request:

| Field | Where it comes from |
| --- | --- |
| `orgId` | The verified token. The person picked the company when they connected |
| `userId` | The verified token |
| `role` | The membership table in D1, read again on every request |
| `tier`, `database` | The `tenants` table in the shared Neon database |

No tool accepts a company or user ID. A token speaks for one company for its whole life, so working in another company means reconnecting.

The token alone isn't enough. Someone removed from a company still holds a valid token for up to an hour, which is why membership and role are checked on every request.

## The tenant router

`src/db.ts` is the only file that opens a database connection. `forTenant` picks the company's database, starts a transaction, sets the company for that transaction only, and runs the query.

- **A company with no row in `tenants` is on the shared tier.** Every new company starts there.
- **An unknown tier or database stops the request.** Guessing could save an enterprise company's orders in the shared database.
- **The enterprise database has row-level security too.** If the router ever picked the wrong database, the company would find no rows there.
- **Query caching is off in both Hyperdrive configs**, because the cache can't see which company a transaction is for.

## Every place that touches company data

| Place | How it carries the company |
| --- | --- |
| Sales tools | `forTenant(ctx, ...)`, a `WHERE org_id = $1` in every query, and RLS behind it |
| Settings | The same, in the company's own database |
| Settings cache (KV) | Every key comes from `tenantKey`, such as `org:<orgId>:settings` |
| Members and invitations (D1) | Every query names `ctx.orgId`. The only exception is `list_my_companies`, which reads the person's own memberships |
| Page bookmarks | They hold a date and an order ID, and give no access: the query still sees one company |
| Logs | The tool's name and an error code only, never a row or a token |
| Resources and prompts | The server has none. A test fails if one is added without isolation tests |
| Durable Objects, queues, Workflows, tasks, events | Later steps will use `tenantObjectName` and `TenantEnvelope` |

`TenantEnvelope` holds the company, the person and a request ID, but no role. Background work may run hours later, so it must look the role up again.

## A company's life

| Moment | What happens |
| --- | --- |
| Created | At a person's first sign-in, with them as its admin |
| Moved to enterprise | The operator runs `npm run tenant:enterprise -- <company ID>`. It moves no data, so it refuses a company that already has some |
| Someone joins | An admin uses `invite_member` and passes on the link, which works once and for 48 hours |
| Someone is demoted | They lose the admin tools on their next call |
| Someone is removed | They are refused on their next request. Their refresh tokens and approvals for the company are deleted too |
| Closed | Not built yet. By hand: remove the members, delete the company's rows, and for an enterprise company delete its Neon project |

## Known limits

- **No email is sent.** An invitation works only for a verified email address, and this server can't verify one. For testing, the operator marks an address as verified in the sign-in database. A real product needs an email service, or a company sign-in that verifies addresses.
- **The settings cache can be out of date.** A change clears the cached copy, but Workers KV can take a minute or more to show that in other parts of the world.
- **Both databases still contain the demo company's rows**, because migration 001 adds them. No one can sign in to that company. A real enterprise database shouldn't have them.
- **Every request asks Neon for the tier**, which adds some waiting time. It isn't cached, because an out-of-date answer could send an order to the wrong database.
- **No sign-in through a company's own identity provider.** This was optional and I left it out.
- **Two databases, one server.** A second enterprise company needs a new binding, a line in `src/db.ts` and `scripts/tenant-databases.ts`, and a deploy.

## Test results

Run on 2026-12-23 on two real Neon test databases, one shared and one for the enterprise company. **All 139 tests have passed**, but not in one clean run.

| Test file | Tests | What it proves |
| --- | --- | --- |
| `test/tenancy/cross-tenant.test.ts` | 35 | A shared company and an enterprise company can't reach each other through any tool, the databases, the settings cache or sign-in. A removed or demoted person loses access on the next call |
| `test/tenant-isolation.test.ts` | 25 | Two companies inside the shared database stay apart. Three planted bugs are each caught, so the checks can fail |
| `test/tenancy/names.test.ts` | 5 | Names and envelopes carry the company |
| `test/auth.test.ts` | 19 | Signing in, tokens and roles |
| `test/sales.test.ts`, `test/orders.test.ts` | 55 | The sales tools still work |

In the full run 132 passed and 7 failed. None of the 7 showed another company's data, and each passed when I ran it again:

- **5 lost or timed out their connection** between my PC and Neon in the US.
- **1 passed the 5-second query limit.** Five orders made at once take turns, and each turn is slow from here. The fifth was refused, and nothing was saved for it.
- **1 was out of date.** It listed the step 06 tools, so I added the new ones.
