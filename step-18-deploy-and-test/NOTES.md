Live URL: https://learn-mcp-step-18.farooqbutt321123.workers.dev/mcp

Staging: https://learn-mcp-step-18-staging.farooqbutt321123.workers.dev/mcp

# Step 18 notes: deploy and test

## What changed from step 17

The tools, the database and the server's logic are the same. New is everything around them:

| Part | Where |
| --- | --- |
| Three environments that share nothing: development, staging, production | `cloudflare.config.ts`, `plan.md` |
| The new Cloudflare tool `cf` instead of Wrangler | `cloudflare.config.ts`, `vite.config.ts` |
| From a push to production: tests, staging, gate, my approval | `.github/workflows/step-18-release.yml` |
| The gate, which reads the results of the checks on staging | `scripts/gate.ts`, `verification/staging.json` |
| A check on the live server that one company can't see the other | `scripts/live-isolation.ts` |
| Releases in parts, and going back | `scripts/release.ts`, `scripts/traffic.ts`, `RELEASE.md` |
| What is checked before and after a release | `REVIEW.md`, `TEST-PLAN.md`, `VERIFICATION.md` |

## How a change reaches customers

1. I push to `main`. GitHub runs all tests.
2. GitHub deploys to staging, and a short check asks the new server whether it answers.
3. The gate compares the server's code with the code that was checked by hand on staging. If one file differs, or a result is missing, it stops here.
4. GitHub asks me. Only after my approval does production change.

## Test results

- 461 of 461 tests on my computer, and all of them on GitHub.
- On staging: 45 attempts to see the other company's data and no leak, 6 of 6 oracle cases, 4 of 4 views, 30 of 30 prompts. `VERIFICATION.md` says what went wrong on the way and which results are weaker.
- On production: the 5 first checks, and the 14 prompts of `TEST-PLAN.md`.
- The second release went through GitHub by itself, after my approval.
- Practice rollback on production: back to version 1 in 16 seconds, then forward again. The server passed the 5 checks each time. Both versions had the same server code.
- `claude.png` shows the sales chart from production in Claude.

## What went wrong

- **GitHub could not create production.** In the first release, Cloudflare answered 403: the key may most likely change a Worker, but not create one. Nothing was created. We made the first deploy from my computer and left the key as it is.
- **The oracle did not match on staging at first.** Staging has other orders than step 17, so two expected answers changed.

## Different from the bootcamp's standard set-up

- **The prompts are typed by hand** and not run in the pipeline, because I have no Claude API credits. The gate reads the results I recorded.
- **No custom domain.** Stockroom does not exist, and a domain costs money.
- **Claude is the only client I tested.**

## Reflection

What I learned: How to put server online safely 

What was hard, and how I got past it: Passing github Checks and configuring  cludflare api safely in github used claude for doing it safely  

What I will learn next on my own: Understanding better How Github workflows Works 
