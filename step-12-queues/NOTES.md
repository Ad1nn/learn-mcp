Live URL: https://learn-mcp-step-12.adanbutt239.workers.dev/mcp

# Step 12 notes: order imports that run in the background

## What changed from step 11

| Part | Where |
| --- | --- |
| The queue, its dead-letter queue and their settings | `wrangler.jsonc` |
| The tables `imports` and `import_failures`, and two new columns on `orders` | `db/migrations/014_order_imports.sql` |
| Reading the CSV text | `src/csv.ts` |
| The message, the consumer, and counting how far an import is | `src/imports.ts` |
| The tools `bulk_import_orders` and `get_import_status` | `src/import-tools.ts` |
| Tests | `test/csv.test.ts`, `test/imports.test.ts`, and additions to the earlier files |
| A file to try, with five bad rows | `samples/orders.csv` |

## How an import travels

1. `bulk_import_orders` checks the header and the size, saves one row in `imports`, and puts messages of 50 rows on the queue. Then it answers with the import ID.
2. Cloudflare hands the messages to the `queue()` handler of the same Worker.
3. For each message the consumer looks up the company's database, skips rows it already handled, checks the rest, checks the person again, and saves. All of that is one transaction.
4. `get_import_status` counts the orders and the failures. Nothing keeps a running total, so nothing can count a row twice.

## Decisions

- **Admins only.** One import can add 500 orders and no tool can delete them.
- **Prices come from the file.** These are past sales. Today's catalog price would make old totals wrong. `create_order` still uses the catalog price.
- **One CSV row is one order with one product.**
- **Row numbers are the spreadsheet's:** the header is row 1.
- **The same file twice is one import.** A hash of the rows finds the first one. If that import was still waiting, its rows are queued again, which also repairs an import whose messages were lost. If it had saved nothing, a new import starts.
- **Limits:** 500 orders and 40 KB, because the text passes through the model's context.

## What is retried and what is not

| Problem | What happens |
| --- | --- |
| A bad row: unknown customer, wrong date | Saved as a failure with its reason. Trying again can't fix it. |
| The person was removed or is no longer an admin | The import is marked refused, and its remaining rows are not saved |
| The database is asleep, slow or unreachable | Tried again 3 times, after 10, 20 and 40 seconds |
| It still fails | The message goes to the dead-letter queue, whose consumer marks the rows failed, so the import finishes |
| A message that doesn't belong to its company's import | Dropped and logged. Nothing is written. |

## Tenant isolation and authority

- Every message carries the tenant envelope: company, user and request ID. It comes from the verified token, never from the file. A `company` column in the file is refused.
- The consumer writes only if that company has that import and that person started it.
- The role is not in the message. It is read from the sign-in database just before each message is saved.
- Tested: a person removed after the first of three messages, and one demoted. In both cases 50 rows were saved, 70 were refused, and giving the role back did not restart the import.

## If clients support file uploads

`bulk_import_orders` would return an upload address instead of taking text: a pre-signed URL to Cloudflare R2, under a key starting with `org:<orgId>:`. The file would go there directly, without passing through the model, so the limit could be far higher. The consumer would read the file from R2 in pieces, and the messages would hold row ranges instead of rows.

## Different from the bootcamp's standard set-up

- The second free Cloudflare account and the newer Neon project, as in step 11.
- `compatibility_date` is 2026-12-22, the newest date the installed local runtime supports, not the day the step was created.

## Test results

On 2026-12-28, on the two Neon test branches, run in groups. Every file passed completely in its last run:

| Tests | Result |
| --- | --- |
| Imports: the same message twice, a person removed or demoted mid-import, another company's import, retries and the dead-letter queue, and the real queue from start to finish | 13 of 13 |
| Orders | 19 of 19 |
| Sales | 36 of 36 |
| Cross-company | 48 of 48 |
| Company isolation in the shared database | 35 of 35 |
| Reading the CSV, names and the `UserState` object | 41 of 41 |
| Drafts, sign-in, widgets, search and skills | all passed |

These were not clean first runs. My internet connection dropped several times, so orders passed on its third try after the connection problems began, cross-company on the second and isolation on the third. Four older test files were also changed, because there are now two more tools and two more tables.

## Live test in Claude

On 2026-12-28, with `samples/orders.csv` (60 rows) in my own company:

- The tool answered at once, while all 60 rows were still waiting. Then 55 orders were saved (SO-1118 to SO-1172) and rows 9, 20, 31, 43 and 57 failed, each with its reason (`claude.png`).
- Sending the same file again saved nothing: still 1 import and 55 orders in the database.
- The first time I asked for the repeat, Claude refused by itself, because the tool's description didn't say that repeats are safe. I added that sentence to the description.

## Prompts to try

1. Import these orders: (paste `samples/orders.csv`)
2. How is my import going?
3. Which rows failed, and why?
4. Import the same file again. (Nothing new is imported)

## ChatGPT

Not tested: I have no paid ChatGPT plan.

## Practice questions

1. B
2. D
3. A
4. C
5. D
6. B
7. A
8. D
9. C
10. B

SCORE:7/10

## Reflection

- What I learned:About queues 
- What was hard, and how I got past it:understanding each part in detail Queues , Consumer , and Producer Used claude to understand them 
- What I will learn next on my own: will work in understanding the queues better 
