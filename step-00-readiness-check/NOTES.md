# Step 00: Readiness check notes

## Setup

- Fork: `Ad1nn/learn-mcp`, cloned with GitHub Desktop to `D:\Work\learn-mcp` (`origin` = my fork, `upstream` = `panaversity/learn-mcp`)
- OS: Windows

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v26.15.0 (README asks for 24.22.1 or later; switch to 24 LTS if a tool refuses 26) |
| npm | 11.21.3 |
| git | 2.56.1.windows.2 |
| Wrangler (`npx wrangler --version`) | 4.173.1 |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending (commit, tag and push in GitHub Desktop) | |
| 2. The terminal | Yes: node, npm, git and wrangler all print versions | |
| 3. Reading TypeScript | Not yet (skipped for now) | To read: 14.4 schemas, 14.5 schema rules, 14.8 async and await |
| 4. HTTP, JSON and APIs | Yes (missed `default_branch` = `main` at first) | |
| 5. SQL basics | Half: keys right, query result wrong (answer is `Karachi Foods \| 500`) | To read: 19.3 Reading SQL (joins, GROUP BY) |
| 6. Keeping secrets safe | Half: knew to revoke a leaked key first; learned `.dev.vars` locally and `wrangler secret put` in production | To read: 14.7 "Where does the key go?", 17.8 |
| 7. Working with Claude in a project | Yes: project has my folder, my fork and "Never commit or push"; `/build-mcp-server` answered remote MCP server over Streamable HTTP, no files edited | |

## Reflection

- What I learned: I have learned a few basics of SQL.
- What was hard and how I got past it: I found TypeScript a bit harder, as I am new to it.
- What I will learn next on my own: I will try to learn at least the fundamentals of TypeScript.
