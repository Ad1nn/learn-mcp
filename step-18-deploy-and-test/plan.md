# Production plan: step 18

Status: **approved by Adan on 31 December 2026.** If the work has to depart from this plan, the plan is changed first and approved again.

## The goal

Stockroom goes live with paying customers. A change must reach them only after it was tested, tried on a copy of production, and approved by a person. If it is bad anyway, going back must take a minute.

## Three environments that share nothing

| | Development | Staging | Production |
| --- | --- | --- | --- |
| For | Building and tests | Trying a change before customers get it | Customers |
| Where | This computer, and GitHub's test jobs | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Address | `localhost:8787` | `learn-mcp-step-18-staging.farooqbutt321123.workers.dev` | `learn-mcp-step-18.farooqbutt321123.workers.dev` |
| Sign-in data (D1) | simulated | `...-staging-auth` | `...-auth` |
| Shared business database (Neon) | local Postgres | project `stockroom-shared-3`, branch `staging` | same project, branch `production` |
| Enterprise database (Neon) | local Postgres | project `stockroom-enterprise-3`, branch `staging` | same project, branch `production` |
| Hyperdrive, caching off | none | 2 | 2 |
| Settings cache (KV), 4 queues, Workflow, Durable Object | simulated | its own | its own |
| Secrets | `.dev.vars` | its own two | its own two |
| Who uses it | Tests | The two test users | The two test users, playing customers |

- `cloudflare.config.ts` holds all three. `--mode staging` or `--mode production` picks one, and an unknown name stops with an error.
- The staging branches are made while the new databases are still empty, so no company's data is ever copied from one environment to the other. Both get the demo data from our own scripts.
- Users and sign-ins are separate too: an account on staging does not exist on production, and a token for one address is refused by the other.
- **No custom domain.** A domain costs money and Stockroom does not exist. With a real one, it is one line in the config (`domains`) and a new `BETTER_AUTH_URL`.

## Secrets

| Secret | Where it lives | Who puts it there |
| --- | --- | --- |
| `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET` | Cloudflare, one pair for each environment | The first deploy of each environment (`scripts/release.ts`) makes random values and hands them to Cloudflare. Nobody sees them |
| Database addresses for the server | Hyperdrive | A script |
| Owner addresses for migrations | `.env.live-staging` and `.env.live-production` on this computer, never committed | Adan pastes them |
| `CLOUDFLARE_API_TOKEN` | GitHub, in the environments `staging` and `production` only | Adan creates it and pastes it |

GitHub never gets a database password. So **migrations run from this computer**, first on staging and later on production, before the code that needs them.

## From a push to production

1. **Push:** the step 17 checks run (types, architecture, search questions, all tests with the company-isolation ones).
2. **All green on `main`:** GitHub builds once for staging and deploys it. A short check asks the new server whether it answers and refuses a call without a token.
3. **By hand on staging,** as the two test users: a live company-isolation check, the 6 oracle questions, the widgets in a browser, the 30 eval prompts. The results go into a file with the exact version they belong to.
4. **The gate:** GitHub refuses to go on if the results are missing, belong to other server code, or are worse than step 17's (29 of 30).
5. **Adan approves** in GitHub, after the review with `REVIEW.md`. Only then does it build and deploy production.

The automatic evals would need paid Claude API credits. The script stays, and the gate reads the results written by hand instead.

Staging and production are two builds of the same commit, because each build contains its own names and IDs. The code is the same.

## Releases and going back

- Each release has a version number, a line in `CHANGELOG.md`, and the commit in its Cloudflare message.
- **Gradual rollout:** new code can first get a part of the requests, for example 10%, while the logs are watched, and then all of them. The very first release has nothing to compare with, so it gets 100%.
- **Rollback:** the previous version gets all the requests again. That changes code only. The database, the queues and the secrets stay as they are.
- So a migration must also work with the previous version: add first, remove in a later release.
- A release that renames or removes the Durable Object class can't be rolled back. It needs its own plan.
- We practise a rollback once, on production, with a harmless second release.

## Room on the free plans

| | Used now | After step 18 | Limit |
| --- | --- | --- | --- |
| Hyperdrive configs | 4 | 8 | 10 |
| D1 databases | 2 | 4 | 10 |
| Hourly jobs (cron) | 2 | 4 | 5 |
| Neon branches in each new project | 0 | 2 | 10 |

Step 19 fills Hyperdrive and cron, so step 20 needs another account. Steps 1 to 17 are not touched.

## What Adan does

1. Create the two Neon projects, a branch `staging` in each, and paste four addresses into the two `.env.live-` files.
2. Create a Cloudflare token and the two GitHub environments, with approval required for `production`.
3. Approve the sign-in of `cf` in the browser, commit and push. Say yes to the first deploy of each environment, and approve each production release in GitHub.
4. Sign in as the test users, run the test plan in Claude, approve `REVIEW.md`, and record the defence.

## Changed during the release

The first deploy of production ran from this computer and not from GitHub. Cloudflare refused GitHub's key (403), most likely because its rights allow changing a Worker but not creating one. Adan approved this way, for the same commit that had passed the gate. Later releases go through GitHub.

## What this plan does not cover

- ChatGPT is not tested, because it needs a paid plan. That checklist item stays open.
- No alert wakes anybody at night. Somebody has to look at the logs.
- Neon's free plan keeps only a short history, so there is no real backup plan for the data.
