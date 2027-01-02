// Does Claude pick the right tool? It asks the 20 prompts of evals/tool-choice.json.
//
//   npm run on -- production run-evals              both parts
//   npm run on -- production run-evals choice    only part 1
//
// Part 1, choice: Claude gets the tool definitions of the live server and says which one it would
//   call. Nothing is run, so prompts that would write something are safe here.
// Part 2, live: three prompts that only read, with the server attached through the MCP connector, so
//   that Anthropic really calls it. Only the read-only tools are switched on.
//
// It needs ANTHROPIC_API_KEY in .env and costs a little on every run. It also needs LIVE_MCP_URL and
// a token (npm run on -- production sign-in first). The results go to evals/results/.
import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { problemWith, type Choice, type EvalCase } from "./eval-check.ts";
import { listTools, liveUrl, tokenOf } from "./live-mcp.ts";

const MODEL = "claude-opus-5-6";
const LIVE_CASES = [1, 5, 7];
const AT_ONCE = 5;

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is not set in .env. Without API credits, do the manual pass: evals/README.md.");
  process.exit(1);
}
const folder = join(import.meta.dirname, "..", "evals");
const set = JSON.parse(readFileSync(join(folder, "tool-choice.json"), "utf8")) as { today: string; cases: EvalCase[] };
const system = `You help the staff of a small distributor through the tools of their sales server. Today is ${set.today}. ` +
  "When a tool fits what the user wants, call it at once instead of asking whether you should.";

const claude = new Anthropic();
const tools = await listTools("first");
const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
let tokensIn = 0;
let tokensOut = 0;

async function choose({ prompt }: EvalCase): Promise<Choice[]> {
  const answer = await claude.beta.messages.create({
    model: MODEL,
    max_tokens: 4_000,
    // Set on purpose, so that a new default can't change our scores.
    output_config: { effort: "medium" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    tools: tools.map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema as Anthropic.Beta.BetaTool.InputSchema })),
    messages: [{ role: "user", content: prompt }],
  });
  tokensIn += answer.usage.input_tokens;
  tokensOut += answer.usage.output_tokens;
  if (answer.stop_reason !== "tool_use" && answer.stop_reason !== "end_turn") throw new Error(`stopped early: ${answer.stop_reason}`);
  return answer.content.filter((block) => block.type === "tool_use").map((block) => ({ tool: block.name, args: block.input as Record<string, unknown> }));
}

async function callLive({ prompt }: EvalCase): Promise<Choice[]> {
  const answer = await claude.beta.messages.create({
    model: MODEL,
    max_tokens: 8_000,
    output_config: { effort: "medium" },
    betas: ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    mcp_servers: [{ type: "url", url: liveUrl(), name: "stockroom", authorization_token: tokenOf("first") }],
    // Everything off, then the read-only tools on: a new write tool stays out by itself.
    tools: [{
      type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false },
      configs: Object.fromEntries(readOnly.map((name) => [name, { enabled: true }])),
    }],
    messages: [{ role: "user", content: prompt }],
  });
  tokensIn += answer.usage.input_tokens;
  tokensOut += answer.usage.output_tokens;
  if (answer.content.some((block) => block.type === "mcp_tool_result" && block.is_error)) throw new Error("the tool answered with an error");
  return answer.content.filter((block) => block.type === "mcp_tool_use").map((block) => ({ tool: block.name, args: block.input as Record<string, unknown> }));
}

type Result = { part: string; test: EvalCase; got: string; problem: string | null };
async function runAll(part: string, cases: EvalCase[], ask: (test: EvalCase) => Promise<Choice[]>): Promise<Result[]> {
  const results: Result[] = [];
  for (let i = 0; i < cases.length; i += AT_ONCE) {
    results.push(...await Promise.all(cases.slice(i, i + AT_ONCE).map(async (test) => {
      try {
        const choices = await ask(test);
        return { part, test, got: choices[0]?.tool ?? "no tool", problem: problemWith(test, choices) };
      } catch (error) {
        // A failed request is not a wrong answer, but it isn't a pass either.
        return { part, test, got: "no answer", problem: `request failed: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}` };
      }
    })));
  }
  return results;
}

const results = await runAll("choice", set.cases, choose);
if (process.argv[2] !== "choice") results.push(...await runAll("live", set.cases.filter((test) => LIVE_CASES.includes(test.id)), callLive));

const cell = (text: string) => text.replaceAll("|", "\\|").replace(/\s+/g, " ");
const passed = (part: string) => `${results.filter((r) => r.part === part && !r.problem).length} of ${results.filter((r) => r.part === part).length}`;
const time = new Date().toISOString();
const report = [
  `# Eval run of ${time}`, "",
  `Model: ${MODEL}, effort medium. Choice: ${passed("choice")} passed.${results.some((r) => r.part === "live") ? ` Live: ${passed("live")} passed.` : ""} Tokens: ${tokensIn} in, ${tokensOut} out.`, "",
  "| # | Part | Prompt | Expected | First call | Result |", "| --- | --- | --- | --- | --- | --- |",
  ...results.map(({ part, test, got, problem }) => `| ${test.id} | ${part} | ${cell(test.prompt)} | ${test.tool ?? "no tool"} | ${got} | ${problem ? `FAIL: ${cell(problem)}` : "pass"} |`), "",
].join("\n");
mkdirSync(join(folder, "results"), { recursive: true });
const file = join(folder, "results", `${time.slice(0, 16).replace(":", "")}.md`);
writeFileSync(file, report);
console.log(`${report}\nSaved in ${file}`);
if (results.some((r) => r.problem)) process.exitCode = 1;
