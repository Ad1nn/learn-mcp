Live URL: https://learn-mcp-step-19.farooqbutt321123.workers.dev/mcp

# Step 19 notes: an intent-driven sales dashboard

## The idea

A manager asks a question, and Claude puts the screen together from parts we approved. Who decides what:

| | Claude | Our server | The page |
| --- | --- | --- | --- |
| Which parts, and in which order | decides | checks against the list | draws only parts it has |
| The period | decides | checks the dates | shows it |
| Every number, name and label | never | reads them for the signed-in company | shows them as plain text |
| Whose data | never | from the token | never |

`show_dashboard` has no field for a number, a title or page code, so Claude can't put a made-up figure on the screen. Its own words stay in the chat, where they look like its own words.

## The parts

| Part | Good for | Code |
| --- | --- | --- |
| Key numbers | results, comparisons, the estimate | `widgets/library/key-numbers.tsx` |
| Chart | trends and rankings by month, product, customer, city, category | `widgets/library/chart.tsx` |
| Table | products without a sale, customers who came back, largest orders, my open work | `widgets/library/table.tsx` |
| Report | a finished sales report | `widgets/library/report.tsx`, on the report screen |
| Form | recording an order | `widgets/order-form`, a screen of its own |

The form and the report are not parts of the dashboard. Saving an order should never be one part among others on a screen that Claude put together.

"My open work" joins three places in one table: the draft order (Durable Object), the latest import (queue) and the latest report (Workflow).

## Ten questions and their screens

| The manager asks | Tool | Screen |
| --- | --- | --- |
| How did we do last quarter? | `show_dashboard` | key numbers, chart by month |
| What are our best sellers? | `show_dashboard` | chart by product |
| Who are our top customers? | `show_dashboard` | chart by customer |
| Which cities bring in the most? | `show_dashboard` | chart by city |
| Compare November with December | `show_dashboard` with `compareWith` | key numbers with the change |
| What didn't sell last month? | `show_dashboard` | table of products |
| Show our biggest orders | `show_dashboard` | table of orders |
| What can we expect next month? | `show_dashboard` | the estimate, chart by month |
| Record an order for Karachi Foods | `open_order_form` | order form |
| Make the 2026 sales report | `generate_sales_report`, then `get_report_status` | report with its progress |

The `monthly-sales-review` skill uses the dashboard too: one screen for the month and one for the trend, where it used to open four charts.

## Decisions

- **`show_dashboard` replaces `get_sales_summary`.** Otherwise Claude would have to choose between two tools for the same job. `answer_business_question` stays for an answer in words, without a screen.
- **The estimate is simple on purpose:** the average of the last three complete months, calculated by the server and labelled "an estimate, not a promise". A company with less than three months of sales gets none, and the screen says why.
- **One live server, no staging.** The free plan allows 10 database connections (Hyperdrive) and this step uses the last two. Step 18 shows the full release path.

## Test results

Measured on 2 January 2027, on version 1.0.0.

| Check | Where | Result |
| --- | --- | --- |
| All tests | this computer, local Postgres | 472 of 472 |
| Company isolation | the real Neon test databases | 6 of 6 |
| First checks after the deploy | live server | 5 of 5 |
| Known answers (the oracle) | live server | 6 of 6 |
| Company isolation: Retailer on the shared database, Small on the enterprise one | live server | 43 attempts, no leak |
| 20 prompts typed by hand | Claude | 20 of 20, two at the second try (`evals/results/2027-01-02-by-hand.md`) |

## Where this worked well, and where a fixed screen is better

**A screen put together by Claude worked well for questions.** Each manager asks something different, and nobody has to learn a menu. One tool with three kinds of parts answers questions that would otherwise need many fixed pages. A wrong choice costs little: the manager sees the wrong chart and asks again, and the numbers on it are still right, because they come from the server.

**A fixed screen is better when:**

- **Something is saved.** The order form is always the same, so people know where each field is and what Save does.
- **Somebody approves something.** A report must look the same to the person who made it and the person who approves it.
- **The same figures are compared every week.** Claude may pick a chart today and a table tomorrow. A weekly meeting needs the same page each time.
- **A missing part matters.** Claude may leave out a part that the manager didn't ask for. A figure that must always be seen, such as overdue payments, belongs on a fixed page.

**What I saw in the log:** after three of the dashboards, Claude also called `answer_business_question`, for figures in words. The two tools overlap. The answer was not wrong, but it cost extra calls.

## Different from the bootcamp's standard set-up

- **Claude is the only client I tested.** ChatGPT was not tested.
- **The prompts are typed by hand**, because I have no Claude API credits.
- **The oracle** (`verification/oracle.json`) asks step 17's questions through the new tool. Case 2 is PKR 240 lower than my step 17 answer, because that one includes an order made by hand (`SO-1118`) that this server doesn't have.

## Reflection

What I learned: About UI and Widget in MCP app

What was hard, and how I got past it:nothing much 

What I will learn next on my own: About changing server into an MCP app
