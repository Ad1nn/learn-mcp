// Talks to the DEPLOYED server over MCP, for the scripts that check it from outside
// (run-evals.ts and compare-oracle.ts). The access tokens are in the environment's file, saved there by sign-in.ts.

// Which people the scripts can act as, and the variable that holds each one's token.
export const PEOPLE = { first: "LIVE_TOKEN_FIRST", second: "LIVE_TOKEN_SECOND" } as const;
export type Person = keyof typeof PEOPLE;

export function liveUrl(): string {
  const url = process.env.LIVE_MCP_URL;
  if (!url) throw new Error("LIVE_MCP_URL is not set. It is the live address, ending in /mcp.");
  return url;
}

export function tokenOf(person: Person): string {
  const token = process.env[PEOPLE[person]];
  if (!token) throw new Error(`${PEOPLE[person]} is empty. Run: npm run on -- <environment> sign-in ${person}`);
  return token;
}

let nextId = 1;
export async function liveRpc<T>(person: Person, method: string, params: Record<string, unknown> = {}, name?: string): Promise<T> {
  const response = await fetch(liveUrl(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokenOf(person)}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name && { "Mcp-Name": name }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: nextId++, method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-checks", version: "1.0.0" },
        },
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401) throw new Error(`The token has run out (they last an hour). Run: npm run on -- <environment> sign-in ${person}`);
  if (!response.ok) throw new Error(`${method} answered ${response.status}`);
  const body = (await response.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

export type LiveTool = { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } };
export const listTools = async (person: Person) => (await liveRpc<{ tools: LiveTool[] }>(person, "tools/list")).tools;

export type LiveAnswer = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
export const callLiveTool = (person: Person, name: string, args: Record<string, unknown>) =>
  liveRpc<LiveAnswer>(person, "tools/call", { name, arguments: args }, name);
