Live URL: https://learn-mcp-step-06.ad1nn.workers.dev/mcp

# Step 06 notes: production data access on Neon

## What changed from step 05

| Step 05 | Step 06 |
| --- | --- |
| The server signs in to Neon as the owner | It signs in as `sales_connector`, which can read the sales tables and add orders, and nothing else |
| A new connection to Neon for every tool call | Hyperdrive keeps connections open and lends one out for each transaction |
| Only `WHERE org_id = $1` keeps companies apart | Postgres also hides other companies' rows (row-level security) |
| Read-only tools | `create_order` writes, in one transaction |

```
Claude → Worker (learn-mcp-step-06) → Hyperdrive → Neon, branch step-06, as sales_connector
```

## Two roles

- **The owner** (`neondb_owner`) runs the migrations and the seed script, from my computer. Its address is only in `.env`, which Git ignores. The Worker never has it.
- **The connector** (`sales_connector`) is the only role the Worker uses. Migration 006 creates it in SQL, because a role made in the Neon console joins `neon_superuser` and gets `BYPASSRLS`, which skips every policy. A test reads `rolbypassrls` and fails if it is ever true.

**FORCE doesn't stop Neon's owner.** `FORCE ROW LEVEL SECURITY` applies the policies to a table's owner, but `neondb_owner` has `BYPASSRLS`, and that right beats FORCE. So FORCE is only a second lock here. The real protection is that the Worker uses a role without that right.

## Branches

| Branch | Used by |
| --- | --- |
| `step-06` | The deployed server, through Hyperdrive |
| `step-06-dev` | `npm run dev`, directly |
| `step-06-test` | `npm test`, which wipes it on every run |

## How a company's rows stay apart

Every tool goes through `forTenant` in `src/db.ts`. It opens a transaction, sets the company from the verified token, runs the tool's queries and commits:

```sql
BEGIN READ ONLY;                                     -- plain BEGIN for create_order
SELECT set_config('app.tenant_id', $1, true);        -- true: only until this transaction ends
-- the tool's queries
COMMIT;
```

Migration 008 gives every table with an `org_id` the same policy: `org_id = current_setting('app.tenant_id', true)`, for reading (`USING`) and for writing (`WITH CHECK`). With no company set, a query sees nothing.

**Why set it for one transaction only?** Hyperdrive lends the same connection to one request after another. A setting that lasted longer could still be there for the next company.

**Why is query caching off?** Hyperdrive's cache recognizes a query by its text and values. It doesn't know which company the transaction was set to, so two companies running the same query could get the same saved answer.

## The gaps row-level security doesn't cover

| Gap | What closes it |
| --- | --- |
| A key that points at another company's row | `org_id` is part of every primary and foreign key (step 05) |
| Error messages that reveal a row exists | "Customer not found" is exactly the same for a missing customer and another company's |
| `TRUNCATE`, which ignores policies | Taken away from both roles |
| Functions and views that run with their owner's rights | A test fails if the connector can reach one |
| Cached answers | Hyperdrive caching is off |
| Rows in the logs | Only the tool's name and the Postgres error code are logged, because an error message can quote a value |

## Which check catches which bug

There are two checks in `test/tenant-isolation.test.ts`. The **data matrix** acts as each company against every table. The **query check** runs each tool's own SQL as the owner, who skips row-level security, and compares the answer with the connector's.

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| 1. A policy on `orders` with `WITH CHECK (true)` | **Catches it:** a row for another company is accepted | Can't see it, because it doesn't test policies |
| 2. A query outside `forTenant` | **Catches it:** the company can't see even its own rows | Not what it tests |
| 3. A tool query with no `org_id` | Can't see it, because row-level security still hides the other rows, so the answer is right | **Catches it:** as the owner, the query returns both companies' rows |

Bug 3 matters although nothing leaks today. It means only one lock is left, and it would leak the day someone runs that query as a role that skips policies.

The planted bugs stay in the tests, where each one is undone or used only inside its test, so every run proves again that the checks can fail.

## The new tools

| Tool | What it does |
| --- | --- |
| `list_orders` | One page of orders, newest first, with filters for period, customer and product |
| `get_sales_summary` | Totals by month, product or customer |
| `create_order` | Records one order at today's prices, and who recorded it |

- **Paging** starts after the last order shown (its date and ID), instead of skipping a number of rows. So an order recorded while someone is paging doesn't make a row appear twice.
- **Prices** are copied from the catalog by the database. The model can't choose one: an extra `unitPrice` field is refused.
- **Order numbers** continue the company's own series. A lock per company stops two orders made at the same moment from getting the same number.
- **Three questions moved.** `monthly_revenue`, `top_products` and `top_customers` left `answer_business_question` for `get_sales_summary`, so the model never has two tools for the same answer.

## Testing

`npm test` wipes `step-06-test`, applies all the migrations and runs the tests on real Postgres, as the connector. It takes several minutes, because the database is in the US and each check opens its own connection.

I tested the live server in Claude: paging through orders, a monthly summary, and recording order SO-1118 for Lahore Traders (PKR 6,850). I haven't tested it in ChatGPT, because I don't have a paid ChatGPT plan.

### How I know the live requests went through Hyperdrive

Postgres can list its open connections. This query runs as the owner on the `step-06` branch:

```sql
SELECT usename, application_name, state, count(*) FROM pg_stat_activity
WHERE usename = 'sales_connector' GROUP BY 1, 2, 3;
```

After the test in Claude it showed three idle connections named `Cloudflare Hyperdrive`, signed in as `sales_connector`. They were still open two minutes after the last request, which is the pool at work.

## Prompts to try

1. Show me my latest orders, 10 at a time.
2. Show me the next page.
3. Which orders from Karachi Foods include Basmati Rice 5kg?
4. Summarize my sales by month for 2026.
5. Record an order for Lahore Traders: 3 Black Tea 950g and 2 White Sugar 5kg.
6. Record an order for Lahore Trader: 1 Black Tea 950g. (The name is misspelled on purpose.)

## Practice questions

Practice:
1. B
2. C
3. D
4. B
5. B
6. A
7. D
8. A
9. C
10. B


Score:7/10


## Reflection

- **What I learned:I got to know about the concept of hyperdrive in cloudflare 
- **What was hard, and how I got past it:understanding how row level security work , by understanding it using ai 
- **What I will learn next on my own: I will learn about how to makesure one company data doesnt leak to another using agent factory bool 
