# Tool design: a bad tool next to a good one

`src/bad-tool.ts` holds a deliberately bad notes tool. It is never registered, so it can't confuse a real client. The good tools are in `src/index.ts`.

| What the model sees | Bad: `notes` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| Name | `notes` says nothing about what it does, and matches every notes request equally | Verb plus object, in the user's own words ("list", "note", "delete"), so a tool search finds the right one |
| Description | None. The model guesses from the name | Says what the tool does, when to use it, and which tool to call next (for example "call list_notes first") |
| Input | `action` is any string and `data` is any optional string, so "show", "remove" or a note's text can all land in the wrong field | Each tool takes only what it needs: a UUID `id`, an `account` of 1 to 100 characters, a `kind` from a fixed list, a `text` of up to 2,000 characters |
| Output | A JSON string inside the text | `structuredContent` that matches an `outputSchema`, plus a short sentence for the user |
| Annotations | None, so the host can't tell reading from deleting | Reads are `readOnlyHint`, `delete_note` is `destructiveHint`, so the host can ask the user before a delete |
| Errors | Throws `ERR_400`, which the model can't act on | Returns `isError` with what went wrong and what to do next |

## Why the good version gets called correctly more often

1. **The model picks tools from text alone.** It never reads the code. A specific name and a description that says *when* to use the tool are the only way it can choose well. Claude also searches a connector's tools by the user's words, so a tool called `notes` with no description may never be picked, or be picked for everything.
2. **Tight schemas make wrong calls fail early.** With an enum for `kind` and a UUID for `id`, a bad call is rejected with a clear message before it touches the data, and the model can fix it and retry. A free-text `action` turns every typo into a silent wrong action.
3. **Splitting by action lets each tool carry its own safety hints.** One `notes` tool that both lists and deletes has to be treated as either always safe or always dangerous. Four tools let the host skip confirmation for reads and ask before a delete.
4. **Recoverable errors keep the conversation going.** "No note has that ID, call list_notes to find it" leads the model to the fix. "ERR_400" leads it to tell the user the server is broken.
5. **Small, structured results save context.** `list_notes` returns short previews a page at a time, and `get_note` returns one full note, so long conversations don't fill up with every note's full text.
