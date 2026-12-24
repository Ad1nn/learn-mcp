Live URL: https://learn-mcp-step-08.ad1nn.workers.dev/mcp

# Step 08 notes: search by meaning

## What changed from step 07

| Part | Where |
| --- | --- |
| pgvector, policy tables, product descriptions | `db/migrations/011_search_by_meaning.sql` |
| The embeddings model, and the stand-in for tests | `src/embeddings.ts` |
| Cutting documents into rules, saving and searching | `src/policies.ts` |
| `search_sales_policy`, `find_products`, `add_policy_document` (admins only) | `src/search-tools.ts` |
| Sample policies for two companies | `policies/` |
| The question set and its check | `evals/retrieval.json`, `scripts/eval-retrieval.ts`, `.github/workflows/step-08-retrieval.yml` |

## How a search works

1. The question becomes 1,024 numbers, made by the same model that embedded the rules (`bge-m3`). Numbers from two models can't be compared.
2. Postgres finds the company's three nearest rules. The company comes from the token, and row-level security hides every other company's rules.
3. Rules under the cut-off are dropped. If none is left, the tool abstains.
4. A rule that contains every word of the question also counts. This is for codes such as CR-3.

## Retrieval results

Measured on 2026-12-23 with the real model, on the Neon test branch (`npm run eval:retrieval`):

| Measure | Result |
| --- | --- |
| Right rule in the top three | 10 of 10 |
| Abstained when it should | 2 of 2 |
| Form codes, by meaning only | 2 of 3: the bare code "CR-3" scored 0.407, under the cut-off |
| Form codes, with search by words too | 3 of 3, so I kept it |
| Products | 5 of 5 |

**Cut-off: 0.465 for policies.** The book suggests starting at 0.5, but one right rule scored 0.485. The best off-topic score was 0.444. **For products it is 0.535**: the best off-topic score was 0.494, and the lowest right one 0.578.

These margins are small and come from few questions. New policies need new questions, and the cut-off may have to move.

The GitHub check uses the stand-in, which only knows a short list of words. Its scores (8 of 10) say nothing about the real search. It fails if they drop.

## Index and cost

Measured on Neon with `npm run explain:search -- 3000`, using made-up passages of two companies:

| Passages | Vector index | What Postgres did | Time in the database |
| --- | --- | --- | --- |
| 30 | Available | Compared every row and ignored the index | 0.1 ms |
| 3,000 | None | Compared every row | 10.8 ms |
| 3,000 | HNSW | Used the index | 2.6 ms |

At today's size the index does nothing. It starts to help somewhere in the thousands, and in exchange its answers are approximate.

Per 1,000 passages:

- **Storage:** about 5.6 MB for the rows and 8.2 MB for the index.
- **Embedding:** at about 40 tokens a rule (my estimate), 40,000 tokens. That is about 43 of the 10,000 free neurons a day.

## Databases

| Database | Used by |
| --- | --- |
| Branch `step-08` | The live server, for shared companies |
| Branch `step-08-test` | `npm test`, which wipes it, `npm run dev` and `npm run eval:retrieval`, which leaves nothing behind |
| Branch `step-08` in `stockroom-enterprise` | The live server, for the enterprise company |
| Branch `step-08-test` in `stockroom-enterprise` | `npm test` and `npm run dev` |

## Test results

On 2026-12-23 all 161 tests passed on the two Neon test branches, run file by file. The file `tenant-isolation.test.ts` needed three runs: the first two lost the connection to Neon, and the third passed all 28.

Tenant isolation: the policy tables have forced row-level security, and `test/search.test.ts` proves that one company's search never returns another company's passage, in the shared database and in the enterprise one.

## Prompts to try

| # | Prompt | Retailer should get | Small should get |
| --- | --- | --- | --- |
| 1 | How much can I take off the price without asking my boss? | 15%, `discounts.md` line 3 | 10%, `discounts.md` line 3 |
| 2 | How many days of annual leave do I get? | Not covered by the policies | The same |
| 3 | Do we sell a hot drink without much caffeine? | Green Tea 25 bags | The same |
| 4 | What is form RT-7 for? | Damaged goods, `returns.md` line 5 | Not covered: Small has no such form |

## Practice questions

1. A
2. D
3. A
4. D
5. D
6. A
7. D
8. B
9. C
10. D

score 7/10


## Reflection

- **What I learned: How Retrieval Works in Databases 
- **What was hard, and how I got past it: Understanding How Retrieval WOrks Using PgVector 
- **What I will learn next on my own:Complete The Business Retrieval Chapters Of Agent Factory Book
