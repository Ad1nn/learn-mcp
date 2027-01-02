# Release checklist

Copy the boxes into the release's notes, and tick them in this order.

## Before

- [ ] The change is in the plan, and `CHANGELOG.md` has a version number and a line for the users
- [ ] New migrations work with the version that is live now, and have run on staging: `npm run on -- staging migrate`
- [ ] Committed and pushed. All tests are green on GitHub, and staging was deployed from that commit

## The gate, on staging

Needed again whenever the server's code changed. Changing only documents keeps the results.

- [ ] Sign in as both test users: `npm run on -- staging sign-in first`, then `second` in a private window
- [ ] Companies stay apart: `npm run on -- staging live-isolation`
- [ ] The numbers are right: `npm run on -- staging compare-oracle`
- [ ] The four views, in a browser, then `npm run on -- staging record-check browser 4 4`
- [ ] The 30 prompts by hand, then `npm run on -- staging record-check evals <right> 30`
- [ ] `VERIFICATION.md` names this commit, and the release is reviewed with `REVIEW.md`. Nothing blocking is open
- [ ] `verification/staging.json` is committed and pushed. The gate says "ready"

## The release

- [ ] New migrations ran on production: `npm run on -- production migrate`
- [ ] Adan approves the release on GitHub, and `node scripts/smoke.ts production` passes
- [ ] The commit gets a tag with the version number, and the changelog its date

**A brand-new Worker** has to be created once from this computer, after the same gate: `npm run release -- production`. GitHub's key may change a Worker but not create one, and it should stay that way, because more rights would also let it delete one.

**A risky change goes out in parts.** In GitHub, start **step-18 release** with **Run workflow** and set the share to 10. Watch for 15 minutes, then give it more:

```text
npm run traffic -- production show
npm run traffic -- production split 50
npm run traffic -- production split 100
```

During a split, one user can meet both versions, one request after the other. So both must understand the same data. A change to the queues, the schedule or the Durable Object class can't go out in parts. The first release can't either.

## What to watch afterwards

In the first 15 minutes, and again the next day. `OBSERVABILITY.md` says how to read the logs.

| Look at | Worry when |
| --- | --- |
| Problems in the logs (`"kind":"problem"`) | There is a kind that wasn't there before, or more than one in 100 calls |
| Answers 401 and 403 | Many more than before: sign-in or permissions broke |
| How long tools take | Twice as slow as before |
| The two dead-letter queues | Anything at all is in them |
| Order imports and reports | One stays unfinished for more than an hour |

With few customers, the numbers say little. So also do three things as a test user: list orders, open the chart, search a policy.

## Going back

Go back first and look for the cause afterwards, if customers see wrong data, can't sign in, or a tool keeps failing:

```text
npm run traffic -- production back
node scripts/smoke.ts production
```

- **If one company could see another's data, going back is not enough.** Say so to Stockroom at once, keep the logs, and find out who saw what in the audit log.
- Going back changes the code only. Orders written meanwhile stay, and so do the database changes.
- It doesn't work across a renamed or removed Durable Object class.
- Tell Stockroom what happened, since when, and what customers should check.
- The next release goes through the whole gate again. Until then, don't approve a waiting run on GitHub: it would bring the bad version back.

## Practice rollbacks

| Date | From | To | How long it took | What we learned |
| --- | --- | --- | --- | --- |
| 2027-01-02, 13:59 | Version 2 (`7c66c30`) | Version 1 (`11a292e`), then version 2 again | 16 seconds, and 19 with the five checks. The way forward also took 16 | One command is enough. Both versions had the same server code, so this shows that the switch works, and not how a real difference between two versions would look |
