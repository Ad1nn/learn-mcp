// Every tenant database, live and test, in one list. The scripts loop over it, so a database
// added here gets every migration from its first day and can't be forgotten.
//
// binding is the Hyperdrive binding in cloudflare.config.ts, also named in src/db.ts. The other
// values are names of variables, never addresses: test in .env, live in .env.live-staging and
// .env.live-production. hyperdrive is the end of the config's name, after the Worker's name.
export const TENANT_DATABASES = [
  {
    name: "shared", binding: "HYPERDRIVE", hyperdrive: "",
    live: { owner: "OWNER_URL", connector: "CONNECTOR_URL" },
    test: { owner: "TEST_OWNER_URL", connector: "TEST_CONNECTOR_URL" },
  },
  {
    name: "enterprise", binding: "HYPERDRIVE_ENTERPRISE", hyperdrive: "-enterprise",
    live: { owner: "ENTERPRISE_OWNER_URL", connector: "ENTERPRISE_CONNECTOR_URL" },
    test: { owner: "ENTERPRISE_TEST_OWNER_URL", connector: "ENTERPRISE_TEST_CONNECTOR_URL" },
  },
] as const;

export const LIVE_OWNERS = TENANT_DATABASES.map((d) => d.live.owner);
export const TEST_OWNERS = TENANT_DATABASES.map((d) => d.test.owner);

// The name cf looks for when it needs a stand-in for a Hyperdrive binding locally.
export const localVariable = (binding: string) => `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
