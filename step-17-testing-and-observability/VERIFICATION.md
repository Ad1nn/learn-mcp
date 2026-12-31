# Verification: step 17, 31 December 2026, commit 7250787

Checked version: the one deployed to `learn-mcp-step-17` on 31 December 2026 at 15:23 (Karachi time), version `0a959187`. The server code has not changed since that deploy. The tagged commit after 7250787 adds only these notes and pictures.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npx tsc`, `npm run check:architecture` and the check's own test | pass | `ARCHITECTURE.md`, [GitHub run 3](https://github.com/Ad1nn/learn-mcp/actions/runs/52969253972) |
| 2. Automated tests | 452 tests on a local Postgres and all of them on GitHub, with the company-isolation tests; 6 of them again on Neon; 30 evals by hand in Claude | tests pass, evals 29 of 30, 1 unclear | `NOTES.md`, `evals/results/2026-12-31-by-hand.md`, [GitHub run 3](https://github.com/Ad1nn/learn-mcp/actions/runs/52969253972) |
| 3. Browser | Adan in their own browser on claude.ai, signed in as Retailer: orders table, sales chart, order form and report view | 4 of 4 opened, and their totals match oracle cases 1, 2 and 7 | `verification/browser/` |
| 4. Domain | 6 oracle cases as two test users, compared by `npm run verify:oracle`; money to the paisa, counts exact, lists in the same order | 5 of 6 in the first run, 6 of 6 after the expected answer of case 12 was corrected | `verification/oracle.md`, `verification/oracle-run.txt` |

## What failed and what I changed

- **Two tools did overlapping or unneeded work.** After the evals, `start_sales_report` and `compare_designs` were removed, all tests ran again, and the server was deployed again.
- **Oracle case 12 did not match in the first run.** Small's company asked for Karachi Foods, and the server refused with "Customer not found" where the oracle expected an empty list. Adan decided that the server is right, so the expected answer changed and the code did not. Nothing of Retailer's was shown.
- **The policies were missing on the live server** when evals 21 and 22 were typed first. They were loaded, and both prompts were typed again.
- **One oracle query was wrong at first.** January to June ended on 1 July and gave 649,360 instead of 649,000. It was corrected before the comparison.
- **The first run on GitHub failed.** The four test jobs stopped while setting up their databases. The guard against wiping the wrong database compared two addresses without their port, and on GitHub only the port differs. The guard now compares the port too. A rehearsal on fresh databases then showed a second problem: the jobs worked as a database superuser, who may do everything, so the test "not even the owner may TRUNCATE a table" could not pass. The jobs now use an owner without superuser rights, as on Neon.
- **The second run on GitHub failed in one test.** GitHub is so fast that one test user made more than 20 changes in a minute, and the server's own limit refused the next one. The server was right. The test file now starts each test with a fresh count, as another one already did.

## What this does not prove

- **The browser check was done by hand, not by an agent.** Claude in Chrome was not connected, so Adan took the pictures and Claude read them. Only Retailer was checked, not Small. The console was not checked for errors, and the chart picture is from before the last deploy.
- **Claude is the only client that was used**, at every level.
- **The enterprise database** was not checked on the live server. Both test companies use the shared one, so only the automated tests cover it.
- **The evals were typed once each.** The model can choose differently next time. 21 of the 30 passed before the two tools were removed and were not repeated. The log holds no arguments, so only the tool was checked.
- **Six oracle cases** cover totals, a ranking, dates, an empty period and one request across companies. Policy search, product search, reports and order writing have no oracle.
- **The data is demo data**, about 100 orders. Nothing here shows how the server behaves with many users or large companies.
