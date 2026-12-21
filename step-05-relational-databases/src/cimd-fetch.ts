// Fetches an app's Client ID Metadata Document (for example Claude's or ChatGPT's
// client.json) when that app first connects. The client_id is a URL the APP chose,
// so this is a request our server makes to an address someone else picked. Keep it tight.
//
// Better Auth's ready-made fetcher (@better-auth/cimd/node) only runs on Node.js. On
// Cloudflare Workers we write our own:
// - https only, and no username or password in the URL;
// - redirects are refused (301, 302, 303, 307, 308), so a document can't bounce us to
//   another address. 304 Not Modified is allowed through: Better Auth revalidates a
//   cached document with If-None-Match and expects it;
// - a time limit, so a slow server can't hold the request open.
// Workers can't reach private or internal network addresses from fetch(), which covers
// the "block special-use addresses" rule the Node fetcher enforces itself.

const TIMEOUT_MS = 5000;

export async function fetchClientMetadataResource(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:") {
    throw new Error(`Client metadata must be served over https, not ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error("Client metadata URLs must not contain credentials");
  }

  const response = await fetch(input, {
    ...init,
    // "manual" hands us the 3xx response instead of following it.
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    throw new Error(`Client metadata at ${url.href} redirected (HTTP ${response.status}); redirects are refused`);
  }
  return response;
}
