Live MCP URL: https://learn-mcp-step-02.ad1nn.workers.dev/mcp

# Step 02 notes: Designing good tools

My step 02 server keeps sales reps' account notes and exposes four tools:

- `list_notes`: one page of notes as short previews (up to 80 characters each), 1 to 50 per page. When there are more, it returns a `nextCursor` to pass back for the next page. Read-only.
- `get_note`: one note in full, looked up by its UUID. Read-only.
- `create_note`: saves a new note with `account` (1 to 100 characters), `kind` (one of `call`, `meeting`, `email`, `follow_up`, `other`) and `text` (up to 2,000 characters).
- `delete_note`: permanently deletes one note by UUID. It is marked with `destructiveHint`, so the client can ask before running it.

**Storage.** The notes live in the Workers KV namespace `learn-mcp-step-02-notes`, bound to the Worker as `NOTES`. Not in memory: Cloudflare runs many copies of the Worker, and any copy can answer the next request, so a note kept in a variable would be missing on the other copies and lost on a restart. Every copy can read KV.

**Eventual consistency, seen live.** After I deleted a test note on the deployed server, `get_note` said it was gone at once, but `list_notes` kept showing it for about a minute. KV's key list can be up to about 60 seconds out of date.

**Recoverable errors.** When a note isn't found, the tool returns `isError` and a message telling the model to call `list_notes` and try again, rather than an opaque code.

**Untrusted text.** Results that contain note text start with a warning that the text is data written by users, not instructions, as a guard against prompt injection.

**Good versus bad design.** `tool-design-comparison.md` compares these tools with the deliberately bad tool in `src/bad-tool.ts`, which is never registered.

## Run, test, deploy

```
npx wrangler kv namespace create learn-mcp-step-02-notes
npm install
npm run typecheck
npm test            # 5 tests
npm run deploy
```

## Clients

- Claude: tested through a custom connector. Screenshot: `claude.png` (TODO: add).
- ChatGPT: not tested, because ChatGPT developer mode (custom MCP servers) isn't available on my plan, so `chatgpt.png` is missing.

## Tool selection prompts

1. "Log that I called Ali at Karachi Foods, he wants a price list on Friday."
   Picked: Write 
2. "What notes do I have so far?"
   Picked: Read 
3. "Show me the full Karachi Foods note."
   Picked: List 
4. "Remind me to email Lahore Traders the invoice next week."
   Picked: Write 
5. "Remove the Karachi Foods note, it's done."
   Picked: Delete 

Practice: 
1. B
2. A
3. C
4. B
5. A
6. B
7. D
8. A
9. C
10. D

## Reflection

What I learned: I got to know about KV and tools 
What was hard and how I got past it: nothing that much 
What I will learn next on my own: I will try to explore CLoudflare CLI 
