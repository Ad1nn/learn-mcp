# Verification: release 1.0.0, server code of commit dac305f

Checked on staging on 1 January 2027. The release may carry a later commit, because this file and the results are saved after the checks. What must be the same is the server's code: `scripts/gate.ts` compares a fingerprint of it (`643102b299031fbd`) and stops the release if one file differs.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Types, the architecture check and its own test, on GitHub | pass | `ARCHITECTURE.md`, [GitHub run](https://github.com/Ad1nn/learn-mcp/actions/runs/53110449157) |
| 2. Automated tests | All tests on GitHub, with the company-isolation ones; 6 isolation tests on Neon; 30 prompts by hand on staging | tests pass, prompts 30 of 30 (two at the second try) | the same run, `evals/results/2027-01-01-staging-by-hand.md` |
| 3. Browser | Adan in their own browser on claude.ai, connected to staging as Retailer: orders table, sales chart, order form, report view | 4 of 4 opened with the right numbers | `verification/browser/` |
| 4. Domain | 6 oracle cases as two test users, on staging | 5 of 6 in the first run, 6 of 6 after two answers were adjusted to staging's data | `verification/oracle.md` |
| Companies apart | `live-isolation` on staging: Retailer on the shared database, Small on the enterprise one | 45 attempts, no leak | `verification/staging.json` |

## What failed on the way

- **The isolation tests on Neon needed three runs.** The first lost its connection, and in the second one test failed because the server could not reach its database. The third run passed. The code was not changed in between. The network is the likely cause, but that is not proven.
- **Oracle case 2 did not match in the first run on staging.** Step 17's data has one order more. Later, the prompts saved three test orders, and Adan decided to keep them. So two expected answers changed, and the server's code did not.
- **Prompts 16 and 18 left no call in the log** in the first pass. Both worked when they were repeated.

## What this does not prove

- **Two of the six oracle answers are weaker.** Claude adjusted them from Adan's answers after seeing the server's numbers, and Adan did not run the queries again.
- **The browser check was done by hand**, on the top part of each view, and as Retailer only. The console was not checked for errors. The pictures are from before the three test orders.
- **Claude is the only client that was used.**
- **The prompts were typed once.** The log holds no arguments, so only the chosen tool was checked.
- **Production has its own databases and secrets.** They are checked after the release, with `scripts/smoke.ts` and `TEST-PLAN.md`.
- **The data is demo data.** Nothing here shows how the server behaves with many users.
