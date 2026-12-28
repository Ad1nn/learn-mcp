Live URL: https://learn-mcp-step-10.ad1nn.workers.dev/mcp

# Step 10 notes: skills that travel with the server

## What changed from step 09

| Part | Where |
| --- | --- |
| The shared `monthly-sales-review` skill, with its summary template | `src/skills/monthly-sales-review/` |
| The template of the `company-playbook` skill | `src/skills/company-playbook/SKILL.md` |
| Serving both: who may see which, and the caching | `src/skills.ts` |
| Reading and saving a company's playbook | `src/playbook.ts`, `db/migrations/012_company_playbooks.sql` |
| The admin tool `update_company_playbook` | `src/company-tools.ts` |
| Tests | `test/tenancy/skills.test.ts`, and additions to the earlier files |

## How a skill reaches the chat

1. The app asks `skills/list`. It gets each skill's name, description and a fingerprint (SHA-256) of every file, not the text itself.
2. When a task fits a description, the app may ask the person to approve the skill. Then it reads the files with `resources/read` and checks them against the fingerprints.
3. If a file changes, its fingerprint changes, and the earlier approval no longer counts.

## What the SDK does, and what we decide

The SDK (`@modelcontextprotocol/server/ext/skills`) answers `skills/list` and `skills/get`, serves the files, checks each entry and tells apps that the extension is there. We decide which skills a caller may see, and that every answer is `private` and never reused (`ttlMs: 0`).

## Decisions

- **The company never appears in a skill's address.** All playbooks have the address `skill://company-playbook/SKILL.md`, and the token decides whose text comes back.
- **A company without a playbook has no playbook skill.** Asking for it gives the same answer as a skill that doesn't exist.
- **Admin text is data.** It sits in a JSON block under a fixed heading, one line per value. Line breaks and hidden characters are refused. This lowers the risk of the text steering the model but can't remove it, so permissions are still checked in the tools.
- **The playbook isn't cached in KV**, unlike the settings. An old copy would come with an old fingerprint.
- **Saving the same playbook again changes no fingerprint**, so nobody is asked to approve it twice.

## Tool descriptions and skills

| What | Where it is now | Why |
| --- | --- | --- |
| The order of the review's steps, and which chart to show for what | Skill | It spans five tools |
| "Say what stands out" (was in `get_sales_summary`) | Skill, in the summary template | It is about writing a review, not about one tool |
| Don't repeat a chart's or table's rows | Stays in the tools | Holds on every call |
| When to use the form and when `create_order` | Stays in the tools | Getting it wrong records an order twice |
| Read the settings before answering about a fiscal year or large orders | Stays in the tool | Apps without skills need it too |

## Tenant isolation

- The shared skill is identical for every company and holds no company's data (tested).
- Each playbook is listed and served only to its own company, through `skills/list`, `skills/get` and `resources/read` (tested, in the shared database and across databases).
- Every skill answer is marked `private` (tested).

## Test results

Server tests on 2026-12-24 and 25, on the two Neon test branches, run file by file. The connection from my PC to Neon was slow and dropped often, so several files needed reruns:

| Tests | Result |
| --- | --- |
| Skills (new) | 16 of 16 in one run |
| Company isolation in the shared database | 30 of 30 in one run |
| Orders | 19 of 19 in one run |
| Sign-in, widgets and names | 33 of 33 in one run |
| Search | all passed in one run |
| Cross-company | 41 of 41, in parts |
| Sales | each of the 36 passed at least once, but never all in one run |

The failures that were left were dropped connections and time limits. One was real: the sales tests' list of tools didn't have the new tool yet.

## Live test in Claude

On 2026-12-26 Claude loaded the `monthly-sales-review` skill from the live server for "Prepare our monthly sales review for November 2026", and went on to load the company playbook skill (`claude.png`).

I then checked the two live databases as the owner:

| Company | Playbook in the shared database | Playbook in the enterprise database |
| --- | --- | --- |
| Small | Target 100,000, and one sign-off step | None |
| Retailer | None | None: not tried |

I tried the playbook live as Small only. That two companies get different playbooks is shown by the automated tests (`test/tenancy/skills.test.ts`), not by a live test.

## Prompts to try

As Retailer:

1. Update our company playbook: monthly sales target 200000, Basmati Rice 5kg is cash on delivery only, and any discount above 10% is signed off by Bilal.
2. Prepare our monthly sales review for November 2026. (154,460, below the target)
3. Who has to sign off a 15% discount, according to our company playbook?

As Small:

4. Update our company playbook: monthly sales target 100000, and Sana signs off all refunds.
5. Prepare our monthly sales review for November 2026. (Above the target, and nothing about Bilal)

## ChatGPT

Not tested: I have no paid ChatGPT plan. The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) listed ChatGPT's support for skills as partial on 2026-12-24.

## Practice questions

1. B
2. C
3. D
4. B
5. B
6. A
7. B
8. B
9. A
10. A

SCORE : 7/10

## Reflection

- What I learned: How skills travels with connectors 
- What was hard, and how I got past it: understanding how skills and resources are  exposed to client understand it using claude and chatgpt 
- What I will learn next on my own: complete the remaining related chapters of agentfactory book 
