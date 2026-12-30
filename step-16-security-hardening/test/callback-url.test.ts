import { afterEach, describe, expect, it, vi } from "vitest";
import { callbackProblem, isPublicAddress, resolvesToPublicHost } from "../src/callback-url";

// Which addresses we may send events to. No sign-in, no Neon and no network.

const OURS = "https://learn-mcp.workers.dev";

describe("the address itself", () => {
  it.each(["https://hooks.receiver.dev/mcp", "https://receiver.dev/a?b=c", "https://hooks.receiver.dev:443/x"])("allows %s", (url) => {
    expect(callbackProblem(url, OURS)).toBeNull();
  });

  it.each([
    "http://hooks.receiver.dev/", "ftp://hooks.receiver.dev/", "not an address", "https://user:pw@receiver.dev/", "https://receiver.dev:8443/", "https://receiver.dev/#x",
    "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://[::1]/", "https://8.8.8.8/", "https://localhost/", "https://localhost./", "https://printer/",
    "https://db.internal/", "https://app.localhost/", "https://nas.local/", "https://learn-mcp.workers.dev/mcp", `https://receiver.dev/${"x".repeat(2_000)}`,
  ])("refuses %s", (url) => {
    expect(callbackProblem(url, OURS)).not.toBeNull();
  });
});

describe("the numbers behind the name", () => {
  it.each(["8.8.8.8", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "2a00:1450:4001::200e", "2001:4860:4860::8888"])("%s is public", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });

  it.each([
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "198.19.0.1", "203.0.113.9", "224.0.0.1", "255.255.255.255",
    "1.2.3.999", "::1", "::", "::ffff:10.0.0.1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001::1", "2001:db8::1", "2002:a00:1::", "64:ff9b::a00:1", "", "receiver.dev",
  ])("%s is not", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  afterEach(() => vi.restoreAllMocks());
  const dnsSays = (a: string[], aaaa: string[] = []) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const v6 = String(input).includes("AAAA");
      return Response.json({ Answer: [{ type: 5, data: "alias.receiver.dev." }, ...(v6 ? aaaa : a).map((data) => ({ type: v6 ? 28 : 1, data }))] });
    });

  it("one private address among public ones is enough to refuse", async () => {
    dnsSays(["93.184.216.34"], ["2606:4700::1111"]);
    expect(await resolvesToPublicHost("receiver.dev")).toBe(true);
    dnsSays(["93.184.216.34", "10.0.0.5"]);
    expect(await resolvesToPublicHost("receiver.dev")).toBe(false);
    dnsSays(["93.184.216.34"], ["::1"]);
    expect(await resolvesToPublicHost("receiver.dev")).toBe(false);
  });

  it("a name with no address is refused", async () => {
    dnsSays([]);
    expect(await resolvesToPublicHost("receiver.dev")).toBe(false);
  });
});
