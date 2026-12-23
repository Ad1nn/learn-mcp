// Every tenant database, live and test, in one list. The scripts loop over it, so a database
// added here gets every migration from its first day and can't be forgotten.
//
// binding is the Hyperdrive binding in wrangler.jsonc, also named in src/db.ts. The other
// values are names of variables in .env, never addresses.
export const TENANT_DATABASES = [
  {
    name: "shared", binding: "HYPERDRIVE", hyperdrive: "learn-mcp-step-07",
    live: { owner: "STEP07_OWNER_URL", connector: "STEP07_CONNECTOR_URL" },
    test: { owner: "TEST_OWNER_URL", connector: "TEST_CONNECTOR_URL" },
  },
  {
    name: "enterprise", binding: "HYPERDRIVE_ENTERPRISE", hyperdrive: "learn-mcp-step-07-enterprise",
    live: { owner: "ENTERPRISE_OWNER_URL", connector: "ENTERPRISE_CONNECTOR_URL" },
    test: { owner: "ENTERPRISE_TEST_OWNER_URL", connector: "ENTERPRISE_TEST_CONNECTOR_URL" },
  },
] as const;

export const LIVE_OWNERS = TENANT_DATABASES.map((d) => d.live.owner);
export const TEST_OWNERS = TENANT_DATABASES.map((d) => d.test.owner);

// The name Wrangler looks for when it needs a stand-in for a Hyperdrive binding locally.
export const localVariable = (binding: string) => `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
