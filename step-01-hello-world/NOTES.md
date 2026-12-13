Live MCP URL: https://learn-mcp-step-01.ad1nn.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers with two read-only tools:

- `greet`: takes a required `name` (1 to 100 characters) and returns a friendly greeting.
- `get_time`: takes an optional IANA `timezone` (default `UTC`) and returns the current time. An unknown zone gives a clear error the model can recover from.

The handler (`createMcpHandler`) is created once. It builds a fresh `McpServer` for every request, so no request data is shared.

## Run locally

```powershell
cd step-01-hello-world
npm install
npm run dev
```

The server listens at `http://localhost:8787/mcp`.

## Test

```powershell
npm run typecheck
npm test
```

`npm test` sends 20 concurrent `greet` calls and checks that each reply has its own name.

To test by hand, keep `npm run dev` running and open the MCP Inspector:

```powershell
npx @modelcontextprotocol/inspector
```

Add a server with Server id `learn-mcp-step-01`, transport **Streamable HTTP** and URL `http://localhost:8787/mcp`. Connect, then go to **Tools**, click **List Tools**, and call both tools.

## Deploy

```powershell
npx wrangler login
npm run deploy
```

The deploy prints the Worker's `*.workers.dev` URL. Add `/mcp` to it and put the result on the first line of this file.

## Clients

- **Claude:** tested by adding the live `/mcp` URL as a custom connector (Customize → Connectors). Screenshot: `claude.png`.
- **ChatGPT:** not tested. ChatGPT developer mode (custom MCP servers) isn't available on my ChatGPT plan, so `chatgpt.png` is missing.

Practice: 
1. C
2. D
3. A
4. D
5. A
6. B
7. B
8. A
9. B
10. C


## Reflection

What I learned: I got to learn and explore about  the MCP Inspector , 
What was hard and how I got past it: i find it hard to understand the typescript code  
What I will learn next on my own: Still I want to learn typerscript at a level where i can Understand the typescript code .

