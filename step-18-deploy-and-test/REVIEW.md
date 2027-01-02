# Review rules for a release

Status: **approved by Adan on 1 January 2027.**

Every release is checked against these rules before Adan approves production. Claude does the review and shows the evidence. Adan decides.

## How a finding is marked

| Mark | Meaning | What happens |
| --- | --- | --- |
| **Blocking** | Customers could see wrong data, lose data, or see another company's data. Or a required check is missing | No release until it is fixed and the check was run again |
| **Important** | Something works badly or is risky, but no data is wrong or open | Fixed in this release, or Adan accepts it in writing with a date |
| **Minor** | Wording, tidiness | Noted for later |

When it isn't clear which mark fits, the higher one counts.

## The rules

**1. It does what the approved plan says, and nothing else.**
- Every changed file belongs to the plan or to a line in `CHANGELOG.md`.
- A change outside the plan is blocking until the plan is changed and approved again.

**2. Companies stay apart, and permissions and secrets hold.**
- All isolation tests pass, and `live-isolation` on staging found no leak. Any leak is blocking.
- The company, user and role still come only from the checked token and the database.
- A new tool has the smallest permission that works. One that changes or sends something asks first.
- No secret, password or token is in the changed files, the logs or the error messages.
- Staging and production share no database, queue, secret or setting.

**3. The rules in `ARCHITECTURE.md` hold.**
- `scripts/check-architecture.sh` passes.
- No commit changes a rule together with the code it governs.

**4. The tools are clear and safe for a model.**
- Names and descriptions say what the tool does and when to use it.
- Inputs are strict, with limits, and no input takes a company or user ID.
- The hints are right: a tool that only reads says so, and one that removes something says so.
- A renamed or removed tool or input is a change for every connected app: first number of the version, and a line in the changelog.

**5. The evidence belongs to this commit.**
- `VERIFICATION.md` names the commit being released, and its results come from staging running that code.
- All tests are green on GitHub. The oracle matches, the four views were looked at, and at least 29 of 30 prompts are right.
- Old or missing evidence is blocking.

**6. We can go back.**
- A migration works with the previous version too: add first, remove in a later release.
- The Durable Object class is not renamed or removed. If it is, the release needs its own plan.

## The reviews

| Release | Commit | Blocking | Important | Minor | Decision |
| --- | --- | --- | --- | --- | --- |
| 1.0.0, first release | server code of `dac305f` | 0 | 1, half fixed | 3 | Adan approved it on GitHub on 1 January 2027 |

### 1.0.0, reviewed on 1 January 2027

| Rule | What was checked | Result |
| --- | --- | --- |
| 1. The plan | Every difference from step 17 in `src`, `widgets`, `db`, `migrations` and `policies`. Only 8 files of `src` differ, all because of the move from Wrangler to `cf`: comments, the server's name, and how text files are loaded | Nothing outside the plan |
| 2. Companies, permissions, secrets | Isolation tests and the live check on staging. 24 secret values were searched for in 185 files: none found. No known problem in the packages. Every ID of staging differs from production's | Holds, with finding 1 |
| 3. Architecture | The check, and its own test | Holds. No rule was changed |
| 4. Tools | Names, descriptions, inputs and hints are the same as in step 17 | Holds |
| 5. Evidence | The gate compared the fingerprint of the server code | Ready |
| 6. Going back | No migration is new compared with production's databases, and the Durable Object class is new there | The first release has nothing to go back to. We practise it with the second |

Findings:

1. **Important: any branch of the repository may use the Cloudflare key.** The GitHub environments have no branch rule, so a workflow on another branch could deploy to staging without the tests, and ask for production. Only Adan can push to the repository, so the risk is small. *Fix:* allow only `main` in both environments. Production has had this rule since 1 January 2027, Staging not yet.
2. **Minor: one key for both environments.** The key of `Staging` could also change production and the other Workers of this account, without the approval. Cloudflare can limit a key to single Workers. Better for a real client.
3. **Minor: a comment in `cloudflare.config.ts` is out of date.** It says that the secrets are typed in by hand. The first deploy makes them. Changing it now would make the staging results invalid, so it goes into the next release.
4. **Minor: the reason for the two failed isolation runs on Neon is not proven** (see `VERIFICATION.md`). If it happens again, look for the cause before the next release.
