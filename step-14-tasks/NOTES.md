Live URL: https://learn-mcp-step-14.adanbutt239.workers.dev/mcp

# Step 14 notes: sales reports as MCP tasks

## What changed from step 13

| Part | Where |
| --- | --- |
| A report covers a range of months. New states: waiting for an answer, cancelled | `db/migrations/016_report_tasks.sql` |
| The tool `generate_sales_report`, and `tasks/get`, `tasks/update`, `tasks/cancel` | `src/report-tasks.ts` |
| The question about a big report, and the check of its answer | `src/report-workflow.ts` |
| Starting and describing a run, shared by the tasks and the plain tools | `src/report-runs.ts` |
| The `TaskStatus` widget, opened by `get_report_status` | `widgets/task-status/` |
| Tests | `test/tasks.test.ts`, and additions to the earlier files |

## How a report becomes a task

The task ID is the Workflow run's ID. Nothing is kept in the Worker's memory.

| The report is | The task is |
| --- | --- |
| being built | `working`, with the real step, such as "Reading orders, page 1 (1 of 3 steps done)" |
| waiting for an answer about its size | `input_required`, with a form |
| built, and later published, refused or expired | `completed`, with the numbers |
| stopped by a step that failed on every try | `failed`, with a plain reason |
| cancelled | `cancelled`, with a plain reason |

## Decisions

- **A range of months, up to 36.** Step 13's reports covered one calendar year, so none could ever be longer than a year.
- **Over 12 months it asks first,** and names the months and the number of orders. Only a form sent with the box ticked is a yes. No answer in 24 hours cancels it.
- **The task is done when the numbers are ready.** A finished task may never change again, so approving and publishing stay outside it, with `approve_report`.
- **Only the person who started a task can follow, answer or cancel it,** not even an admin. Admins see the report with `get_report_status`.
- **Cancelling marks the report first, then terminates the run.** If terminating fails, the run still can't finish a cancelled report.
- **The widget is on `get_report_status`.** In a Claude chat, a tool with a widget of its own is never run as a task.
- **Apps without Tasks** get a normal answer from `generate_sales_report`, and `start_sales_report` still works. A report over 12 months is refused there, because they can't show the question.

## Tenant isolation and authority

- The company and the person come from the token on every `tasks/` request.
- Another company's task, a colleague's and one that doesn't exist all give the same error: "Task not found".
- The answer to the question carries who gave it. The Workflow checks that it is the person who started the report, and that they are still in the company.

## Client support (checked 2026-12-29)

- Claude: Tasks are generally available on Pro, Max and Ultra, and work in new chats ([Claude Code docs](https://code.claude.com/docs/en/mcp#mcp-tasks-in-the-cloud)). On the Free plan only some accounts have them.
- The MCP [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists no Tasks support for ChatGPT.

## Different from the bootcamp's standard set-up

- The second free Cloudflare account, as in steps 11 to 13.
- `compatibility_date` is 2026-12-22, the newest date the installed local runtime supports, not the day the step was created.

## A bug the tests found

`tasks/update` never saw the person's answer. The MCP SDK takes `inputResponses` out of the request's params and hands them over separately, in `request.mcpReq.inputResponses`. My handler looked in the params.

## Test results

On 2026-12-29, on the two Neon test branches, run in groups. Every one of the 299 tests has passed:

| Tests | Result |
| --- | --- |
| Tasks: start to result, the question and each answer to it, 24 hours without an answer, a person removed while the task waits, cancelling, someone else's task | 20 of 20 |
| Reports and widgets | 21 of 21 |
| Orders, imports, sales and drafts | 75 of 75 |
| Cross-company | 52 of 52 |
| Search, skills, names, sign-in, CSV and the `UserState` object | 92 of 92 |
| Company isolation in the shared database | 39 of 39 |

These were not clean first runs. Six task tests failed because of the bug above. Two older tests failed because their lists didn't know the new tool and widget. One order test failed because the database was too slow, and passed when repeated.

## Live test in Claude

On 2026-12-29, on Claude Pro, in my own company with the demo sales. How each report ended was checked in the database and in Cloudflare's list of Workflow runs:

| Test | Result |
| --- | --- |
| Report for January to December 2026 | Built in about 5 seconds: 107 orders, the same number as a separate count in the database. It now waits for an admin's approval |
| Report for July 2025 to December 2026 (18 months) | Claude showed the question. I refused, and the report was cancelled: "the person who started this report chose not to build it" |

Not tried live, only in the automatic tests: answering yes to the question, and stopping a running task.

## Prompts to try

Use a new chat, with the step 14 connector on and the older ones off.

1. Generate the sales report for January to December 2026.
2. Show me the status of my report. (Opens the widget)
3. Generate a sales report from July 2025 to December 2026. (Asks you to confirm: tick the box and submit)
4. Generate a sales report from June 2025 to December 2026. (When it asks, tell Claude: stop this report)
5. I approve the 2026 report. Publish it.

## ChatGPT

Not tested: I have no paid ChatGPT plan.

## Practice questions

Practice:

1. B
2. D
3. C
4. B
5. C
6. C
7. D
8. C
9. D
10. A

Score : 8/10

## Reflection

- What I learned: About tasks and MCP extension
- What was hard, and how I got past it: Understanding relation between tasks and workflows Used Agentfactory Book to understand it 
- What I will learn next on my own: Discover more about MCP extensions 
