Live URL: https://learn-mcp-step-13.adanbutt239.workers.dev/mcp

# Step 13 notes: yearly sales reports that survive a crash and wait for approval

## What changed from step 12

| Part | Where |
| --- | --- |
| The Workflow and its binding | `wrangler.jsonc` |
| The table `sales_reports` | `db/migrations/015_sales_reports.sql` |
| The Workflow class: the steps, the wait, the final checks | `src/report-workflow.ts` |
| The SQL that each step runs | `src/reports.ts` |
| The tools `start_sales_report`, `get_report_status` and `approve_report` | `src/report-tools.ts` |
| Tests | `test/reports.test.ts`, and additions to the earlier files |

## How a report travels, and why each step is safe to run twice

| Step | What it does | If it runs twice |
| --- | --- | --- |
| `open report` | Fixes the last order that counts | The first answer is kept |
| `read orders, page N` | Reads 500 orders, returns only subtotals | It gives the same subtotals |
| `save report` | Adds up the pages, saves the report | It writes the same values again |
| `wait for approval` | Sleeps up to 7 days | Nothing is written |
| `publish report` | Checks both people again, then publishes | A published report is left alone |

While it waits, the run is stored by Cloudflare and uses no CPU. `approve_report` sends the event that wakes it.

## Decisions

- **Any member can start a report. Only admins approve,** and an admin may approve their own. A company with one admin could otherwise never publish.
- **Who sees it:** the person who started it and the admins. After publishing, everyone in the company.
- **A year is a calendar year,** January to December, not the company's fiscal year.
- **Asking twice gives the same run,** while that person's report for that year is running or waiting.
- **The report is kept in Neon.** Cloudflare's free plan forgets a finished run after 3 days.
- **Orders added while it is being built don't count,** so all pages agree.

## When something goes wrong

| Problem | What happens |
| --- | --- |
| A step fails | Tried again 5 times, after 10, 20, 40, 80 and 160 seconds |
| It fails on every try | The report is marked failed, with the step, a plain reason and what to do next |
| Nobody approves within 7 days | The report expires |
| The approver is no longer an admin, or the starter has left | The report is refused, and being invited back doesn't revive it |
| The run was recorded but never began | The next `start_sales_report` for that year starts it |

## Tenant isolation and authority

- Every run carries the tenant envelope: company, user and request ID, from the verified token. There is no role in it.
- Each step looks up the company's database again, and its writes name the company, the run and the person who started it.
- Another company's run ID gets exactly the same answer as one that doesn't exist.
- Right before publishing, both people's rights are read from the sign-in database.

## A bug the tests found

A run with a forged envelope (the right company, the wrong person) could not read or publish a report, but its failure handler could mark that report as failed. Every write now names the person who started the report too.

## Limits on the free plan (checked 2026-12-28)

3,000 steps a day, 1 MB per step result, 1,024 steps per run and 100 runs working at once. Waiting runs don't count.

## Different from the bootcamp's standard set-up

- The second free Cloudflare account, as in steps 11 and 12.
- The enterprise database is the default branch of a new Neon project, `stockroom-enterprise-2`, because the old project had no branches left.
- `compatibility_date` is 2026-12-22, the newest date the installed local runtime supports, not the day the step was created.

## Test results

On 2026-12-28 and 29, on the two Neon test branches, run in groups. Every one of the 276 tests has passed:

| Tests | Result |
| --- | --- |
| Reports: start to published, a step that fails and is retried, one that fails on every try, expiry, an approver demoted or removed and a starter removed between approval and publish, every step run twice, another company's run | 11 of 11 |
| Orders | 19 of 19 |
| Cross-company, imports, skills, search, sign-in and widgets | 124 of 124 |
| Company isolation in the shared database | 38 of 38 |
| Sales, drafts, CSV, names and the `UserState` object | 84 of 84 |

These were not clean first runs. My internet connection dropped several times. After the fix described above, 3 of the report and order tests and 11 of the 124 failed, all with lost or slow connections, and passed when repeated on their own.

## Live test in Claude

On 2026-12-29 (Pakistan time), in my own company with the demo sales:

- The 2026 report was started, built and then waited for approval: 107 orders, 1,435 units, revenue 1,250,010. A separate count in the database gave the same numbers.
- I approved it as the company's admin, and it was published about three minutes after it was started.
- In the Cloudflare dashboard the run first showed as Running and then as Completed.

## Prompts to try

1. Start the yearly sales report for 2026.
2. How far is my report?
3. Show me its numbers. (Read them before you approve)
4. I approve this report. Publish it.
5. Is it published?

## ChatGPT

Not tested: I have no paid ChatGPT plan.

## Practice questions

Practice:

1. C
2. B
3. A
4. D
5. B
6. B
7. A
8. C
9. D
10. B

score :9/10


## Reflection

- What I learned: Leanred about the cloudflare workflows 
- What was hard, and how I got past it:understanding cloudflare workflow tried to understand it using official docs 
- What I will learn next on my own: complete the reading and understanding of official docs of cloudflare workflows
 