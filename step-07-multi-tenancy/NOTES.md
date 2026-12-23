Live URL: https://learn-mcp-step-07.ad1nn.workers.dev/mcp

# Step 07 notes: many companies on one server

The isolation decision, its limits and the test results are in [TENANCY.md](TENANCY.md).

## What changed from step 06

| Step 06 | Step 07 |
| --- | --- |
| Every company is in one Neon database | Small companies share one, and an enterprise company has its own Neon project |
| The user and company are worked out per request | So are the role and the tier, in one place: `src/tenant.ts` |
| One Hyperdrive config | One for each database. `src/db.ts` picks between them |
| Migrations run on one database | `npm run db:migrate` runs them on every live database |
| No company settings | Currency, fiscal year start and sales threshold, saved in Neon and cached in Workers KV |
| The only member tool lists members | Admins can also invite and remove people |

```
                                    ┌→ Hyperdrive → shared Neon database (many small companies)
Claude → Worker → tenant → router ──┤
                                    └→ Hyperdrive → the enterprise company's own Neon project
```

## Databases

| Database | Used by |
| --- | --- |
| Branch `step-07` | The live server, for shared companies |
| Branch `step-07-test` | `npm test`, which wipes it on every run, and `npm run dev` |
| Project `stockroom-enterprise` | The live server, for the enterprise company |
| Its test branch | `npm test` and `npm run dev`, as above |

## The new tools

| Tool | Who | What it does |
| --- | --- | --- |
| `list_my_companies` | Everyone | Lists my companies, and says to reconnect to work in another one |
| `get_company_settings` | Everyone | Shows the settings |
| `update_company_settings` | Admins | Changes them. A new currency only changes the label |
| `invite_member` | Admins | Gives a link to pass on. The server sends no email |
| `remove_member` | Admins | Removes a person, who loses access on their next call |

## Testing

`npm test` wipes both test databases, applies all the migrations and runs 139 tests on real Postgres. It takes 15 minutes or more from here, because the databases are in the US. The results are in [TENANCY.md](TENANCY.md#test-results).

I tested the live server in Claude with two people, Retailer and Small. I haven't tested it in ChatGPT, because I don't have a paid ChatGPT plan.

### How I know which database each company reached

After the test I counted each company's orders in both live databases, as the owner:

| Company | Shared database | Enterprise database |
| --- | --- | --- |
| Small | 107 orders | 0 |
| Retailer | 0 | 108: the 107 demo orders, and SO-1118 recorded in Claude |

Retailer's new fiscal year start is also only in the enterprise database. Both databases showed idle `sales_connector` connections named `Cloudflare Hyperdrive`.

Small accepted Retailer's invitation and connected once for each company, so the company picker works on the live server too.

## Prompts to try

As Retailer:

1. Which company am I in, and what are its settings?
2. Change our currency to USD and start our fiscal year in January.
3. Record an order for Lahore Traders: 5 Black Tea 950g.
4. Invite small@example.com as a member.

As Small, connected to small's company:

5. Which company am I in, and what are its settings?
6. Show me order SO-1118. (It is Retailer's, so it must not be found.)

As Small, connected to Retailer's company:

7. Show me my latest order.
8. Change our currency to EUR. (Small is only a member there, so it must be refused.)

## Practice questions

Practice:

1. D
2. B
3. C
4. C
5. B
6. D
7. C
8. A
9. B
10. A

Score : 8/10

## Reflection

- **What I learned:got to learn how multi tenancy works 
- **What was hard, and how I got past it: understanding how multi tenancy works read few topics in agentfactory book
- **What I will learn next on my own: I  will read business retrieval chapter in Agentfactory Book
