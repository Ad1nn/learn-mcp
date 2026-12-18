Live URL: https://learn-mcp-step-03.ad1nn.workers.dev/mcp

# Step 03 notes: resources and prompts

## The three MCP primitives, and who controls each

| Primitive | What it is | Who decides to use it |
| --- | --- | --- |
| **Tool** | An action the server can run, such as "create a note". | The **model**. It reads the tool's name and description and decides when to call it. |
| **Resource** | Read-only data at a fixed address (a URI), such as `note://3f2b...`. | The **app or the user**. The host app lists them, and the user (or the app) attaches one to the chat. The model does not read them on its own. |
| **Prompt** | A ready-made message template with arguments, such as `summarize_notes`. | The **user**. A person picks it, often from a slash menu or a "+" menu, and fills in its arguments. |

So the same notes can now be reached three ways: the model can call the notes tools, the user can attach a note as a `note://{id}` resource, and the user can pick the `summarize_notes` prompt.

## Tool, resource or prompt?

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model needs to find notes on its own while answering ("what did we say to Karachi Foods?"). Paging with a cursor keeps results small. |
| `get_note` | Tool | The model reads a note in full when it decides it needs one. Kept even though the resource does the same, because some clients don't show resources yet, so a tool is the path that works everywhere. |
| `create_note` | Tool | It changes data. Only tools can do that; resources are read-only. |
| `delete_note` | Tool | It changes data, and `destructiveHint` lets the host ask the user first. |
| `note://{id}` (resource template, plus one resource per note in `resources/list`) | Resource | A note is data with a stable address that a rep wants to attach to a chat on purpose. The user stays in control of what goes into the conversation. |
| `summarize_notes` (optional `tag`) | Prompt | It is a task a person starts on purpose ("summarize this week's notes"), with an argument they fill in. It doesn't run anything itself: it fills in a message that tells the model which tools and resources to use. |
| List-changed notice | Notification | Not a primitive: it tells listening clients that the resource list changed, so they can call `resources/list` again. |

**Anything that should move?** Nothing has to move. `get_note` and the `note://` resource overlap on purpose: the resource is for the user to attach, the tool is for the model and for clients that hide resources. In step 10 the "how to summarize notes" know-how would fit better as a **skill** than as this prompt.

## Why the list-changed notice only reaches some clients

When `create_note` or `delete_note` runs, the server calls `mcpHandler.notify.resourcesChanged()`. That publishes an event on an **in-memory event bus inside one running copy of the Worker**. Only clients that have a `subscriptions/listen` stream open **on that same copy** receive `notifications/resources/list_changed`.

- The 2026-07-28 spec has no sessions, so the server has no list of "connected clients". The only clients it can reach are the ones holding a listen stream open right now.
- Cloudflare runs many copies of the Worker. A note created through one copy doesn't reach a listen stream held open by another copy, because the event bus lives in memory and is not shared.
- **Why that's fine for this step:** the notice is only a hint to re-list. Every `resources/list` reads fresh from KV, and the results say `ttlMs: 0` (don't cache), so a client that misses the notice still sees the new note the next time it lists. When the notices must reach everyone, the `createMcpHandler` `bus` option takes a shared event bus (for example one built on Durable Objects, step 11).

## Watching the notification arrive (two curl commands)

Start the server with `npm run dev` in this folder. Then run these in **Git Bash** (the quoting is for bash, not PowerShell).

**Terminal 1: hold a listen stream open** (it stays open; stop it with Ctrl+C when done):

```bash
curl -N http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0.0"}}}}'
```

**Terminal 2: create a note while the stream is open:**

```bash
curl http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"account":"Quetta Dry Fruits","kind":"call","text":"Asked for almond prices."},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0.0"}}}}'
```

Terminal 1 first shows `notifications/subscriptions/acknowledged`, and after the second command it shows `notifications/resources/list_changed`.

## ChatGPT

ChatGPT developer mode (custom MCP servers in ChatGPT Plugins) isn't available on my account, so there is no `chatgpt.png` for this step. I test in Claude and check resources and prompts with the MCP Inspector instead.

## Why prompts are rarely used vs skills (my words)

Prompts are rarely used because people often prefer writing them at the moment according to the situations the other reason can be the concept of storing pre defined prompt is not as much popular in general public as skills on the other hand skills are used widely because they give the agents abilities to perform certain task or to things in a certain manner according to the respected problem or the way they should be doing , using or  creating things etc 


## Practice answers

1. A
2. C
3. B
4. D
5. D
6. A
7. C
8. C
9. D
10. C

##  Reflection

Got to learn about Resources and Prompts and how they are stored , got an error while testing the prompt in claude.ai and fixed it 


