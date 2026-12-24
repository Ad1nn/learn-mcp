import { realEmbedder, type Embedder } from "../src/embeddings.ts";

// The real model for scripts. The Worker reaches it through its AI binding, and a script on your
// computer calls the same model over HTTPS with a token from .env.
export function workersAi(): Embedder {
  const account = process.env.WORKERS_AI_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_API_TOKEN;
  if (!account || !token) throw new Error("Set WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .env. See .env.example.");
  return realEmbedder(async (text) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/baai/bge-m3`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!response.ok) throw new Error(`Workers AI answered ${response.status}. Check the token's permission and the daily allowance.`);
    // The REST API wraps the model's answer in "result". The binding doesn't.
    return ((await response.json()) as { result?: unknown }).result;
  });
}
