# Evals: does the model pick the right tool?

Tests show that a tool works when it is called. They can't show that Claude calls the right one, because Claude chooses by reading the names and descriptions. That is what these 30 prompts measure.

`tool-choice.json` holds what a sales manager or an employee might type, with the tool Claude should call first, the arguments that matter and the widget that should open. Prompt 30 should call no tool at all.

`retrieval.json` is a different set, from step 8: does the policy search find the right rule? Run it with `npm run eval:retrieval`.

## With Claude API credits

`npm run on -- staging run-evals` asks all 30 in two parts and writes a table to `results/`. Part 1 only asks Claude to choose, so nothing is run. Part 2 lets Anthropic call the live server for three prompts, with the read-only tools only. It needs `ANTHROPIC_API_KEY`, `LIVE_MCP_URL` and a token (`npm run on -- staging sign-in first`) in `.env`. The step suggests `.dev.vars` for the key, but everything in that file is handed to the Worker, which must never see it. It costs a little on every run.

## By hand, without credits

1. Connect the live server in Claude with the demo company, and start a **new chat for each prompt**. Otherwise an earlier answer helps the next one.
2. Type the prompts in the order of their numbers.
3. **Decline when Claude asks you to confirm** (15, 18, 19 and 28), so nothing is saved. The choice of the tool is what counts. Two prompts do save something small in the demo company without asking: 16 starts a draft order, and 24 builds a report that nobody has to approve.
4. Then run `npm run on -- staging read-audit <start time> <end time>`. It lists which tool was called when, from the server's own audit log.

The audit log holds no arguments, on purpose. Look at those, and at the widget, in the chat.

## When one fails

Don't start with the prompt. Read the two descriptions the model chose between: usually both promise the same thing. Then change a description, or merge or remove a tool, run the set again, and keep both results.
