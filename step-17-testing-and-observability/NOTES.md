Live URL: https://learn-mcp-step-17.farooqbutt321123.workers.dev/mcp

# Step 17 notes: testing and observability

## What changed from step 16

| Part | Where |
| --- | --- |
| One JSON log line for each tool call, queue message and Workflow step, and spans in the trace | `src/observe.ts`, used by `src/guard.ts`, `src/db.ts` and the background work |
| One request ID from the call to its background work | `src/observe.ts`, `src/tenant.ts` |
| Logs and traces switched on | `wrangler.jsonc`, `observability` |
| Where to look when something breaks | `OBSERVABILITY.md` |
| The five architecture rules, the check, and a test of the check | `ARCHITECTURE.md`, `scripts/check-architecture.sh`, `scripts/check-architecture.test.sh` |
| 30 prompts for tool choice, and the eval script | `evals/tool-choice.json`, `scripts/run-evals.ts` |
| The comparison with answers worked out by hand | `verification/`, `scripts/compare-oracle.ts` |
| Checks on every push | `.github/workflows/step-17-checks.yml` |

**Two tools are gone, by my decision after the first eval pass.** `start_sales_report` did the same job as `generate_sales_report`, which also works in apps without tasks. `compare_designs` was made for learning in step 5, and no sales team would ask for it. The server now has 26 tools.

A tool that hides a broken database behind a polite answer was logged as "refused" in step 16. It is now logged as "failed", in the audit log too.

## What each kind of check catches

| Check | Catches | Can't catch |
| --- | --- | --- |
| Unit tests | Wrong logic in one function | Whether the parts fit together |
| Tests over MCP, as two users | Wrong permissions, a leak between companies, a broken protocol | Which tool Claude picks |
| Evals | Names and descriptions that mislead the model | Wrong numbers |
| Architecture check | Code that goes around a boundary | A mistake inside the boundary |
| Oracle | Wrong business answers | Questions nobody thought of |

## The architecture check fails when it should

`import { Client } from "pg";` was added to the first line of `src/sales-tools.ts` on purpose, the check ran, and the edit was undone. It was never committed. The check printed this and ended with exit code 1:

```text
RULE BROKEN: 1. only src/db.ts imports the database driver
  src/sales-tools.ts:1:import { Client } from "pg";
1 crossing(s). ARCHITECTURE.md explains each rule. Change the code, or propose a new rule in a change of its own.
```

## Different from the bootcamp's standard set-up

- **Wrangler and `wrangler.jsonc` instead of `cf`.** The bootcamp moved to the new Cloudflare CLI while I was between steps. I stay on Wrangler for this step, so that a change of tools and a change of code don't come together.
- **No Claude API credits.** So `npm run evals` was written but not run, and the prompts were typed by hand in Claude instead (all 30, see Evals).
- The API key would go in `.env` and not in `.dev.vars`, because everything in `.dev.vars` is handed to the Worker.
- `compatibility_date` is 2026-12-22, the newest date the installed local runtime supports.

## Test results

On 2026-12-31, on a Postgres on my computer: all 452 passed, in groups side by side. Before I removed two tools it was 460 of 460; the 8 tests that are gone covered only those tools.

`npm run test:neon`, the main company-isolation tests on the real Neon test databases: 6 of 6.

On GitHub, all five jobs passed in the [third run](https://github.com/Ad1nn/learn-mcp/actions/runs/52969253972). The first two runs failed because of the database set-up and one test. `VERIFICATION.md` says what was wrong.

Pictures: `claude.png` (the green GitHub run), `claude-evals.png` (the eval results) and `claude-trace.png` (the trace of one `list_orders` call on the live server: 382 ms for the tool, of which 107 ms for the database transaction).

## Evals

By hand in Claude, 29 of 30 prompts got the expected tool, and 1 (the file import) is unclear. 22 were typed before two tools were removed, and 8 after it. Prompt 24 was repeated on the new version, and Claude checked the report that already existed instead of starting one. The table is in [evals/results/2026-12-31-by-hand.md](evals/results/2026-12-31-by-hand.md). Claude is the only client I used.

## Verification

[VERIFICATION.md](VERIFICATION.md) has the four levels, what failed and what this does not prove. I worked out 6 business answers with my own SQL in Neon, starting from frames and hints that Claude gave me. The live server agreed on 5, and I decided that the server was right on the sixth. The pictures of the four widgets are in `verification/browser/`.

## Reflection

What I learned: About Testing and Observation on cloudflare workers 

What was hard, and how I got past it: Running SQL queries got few wrong at first used claude to take hints 

What I will learn next on my own: About Testing and Observability criteria 
