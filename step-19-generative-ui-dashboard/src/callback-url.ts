// Is this a web address we may send events to? The address comes from an app, so without these
// checks someone could make our server knock on doors inside a private network (called SSRF).
//
// One gap remains. We look the name up ourselves and then fetch() looks it up again, because a
// Worker can't tell fetch() which address to connect to. A name that changes in between would get
// past us. Workers run outside any private network of ours, which keeps the harm small.

const MAX_LENGTH = 2_000;

// The checks that need no network. Returns what is wrong, or null.
export function callbackProblem(text: string, ownAddress: string): string | null {
  if (text.length > MAX_LENGTH || !URL.canParse(text)) return "delivery.url is not a valid address";
  const url = new URL(text);
  if (url.protocol !== "https:") return "delivery.url must start with https://";
  if (url.username || url.password || url.hash) return "delivery.url must have no user name, password or #fragment";
  if (url.port) return "delivery.url must use the standard https port";
  // An address made of numbers never needs to be allowed: real receivers have a name. URL has
  // already turned forms such as 0x7f.1 into 127.0.0.1.
  const host = url.hostname.replace(/\.$/, "");
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return "delivery.url must use a host name, not an IP address";
  if (!host.includes(".") || /\.(localhost|local|internal|lan|home|corp|test|invalid|example|onion|arpa)$/.test(host)) return "delivery.url must be a public host";
  if (host === new URL(ownAddress).hostname) return "delivery.url can't be this server itself";
  return null;
}

const PRIVATE_V4: [base: string, bits: number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
];
const asNumber = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);

export function isPublicAddress(ip: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const n = asNumber(ip);
    return ip.split(".").every((part) => Number(part) <= 255) && !PRIVATE_V4.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(asNumber(base) / 2 ** (32 - bits)));
  }
  if (!ip.includes(":")) return false;
  // Public IPv6 addresses all start with 2 or 3. Of those, some blocks are special: 2001:0000 to
  // 2001:01ff (tunnels), 2001:db8 and 3fff:0 (examples) and 2002 (which wraps an IPv4 address).
  const [first = "", second = ""] = ip.toLowerCase().split(":");
  const [a, b] = [Number.parseInt(first || "0", 16), Number.parseInt(second || "0", 16)];
  if (a < 0x2000 || a > 0x3fff) return false;
  return !(a === 0x2001 && (b < 0x200 || b === 0xdb8)) && a !== 0x2002 && !(a === 0x3fff && b < 0x1000);
}

// Looks the name up, and says yes only if EVERY address behind it is public. Called right before
// each request, not only when the app subscribes: a name can point somewhere else tomorrow.
export async function resolvesToPublicHost(host: string): Promise<boolean> {
  const lookUp = async (type: "A" | "AAAA"): Promise<string[]> => {
    const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error("The DNS look-up failed");
    const { Answer = [] } = (await response.json()) as { Answer?: { type: number; data: string }[] };
    // 1 is an IPv4 address and 28 an IPv6 one. Aliases (type 5) are followed for us.
    return Answer.filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
  };
  const addresses = (await Promise.all([lookUp("A"), lookUp("AAAA")])).flat();
  return addresses.length > 0 && addresses.every(isPublicAddress);
}
