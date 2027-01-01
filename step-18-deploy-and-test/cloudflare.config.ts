import { bindings, defineConfig, exports, triggers } from "cf/config";
// Only the types of its classes and handlers are used here, for env and exports in our code.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Cloudflare's config for this Worker, once per environment. "cf deploy --mode staging" gives the
// staging one. Two environments share NOTHING: every ID and name below belongs to one of them.
//
// None of these values is a secret. IDs only work for somebody signed in to the account.
const ENVIRONMENTS = {
  // Your own computer: "npm run dev" and the tests. Everything is simulated, so these IDs don't
  // exist. The exception is Workers AI, which has no local version.
  development: {
    worker: "learn-mcp-step-18-dev",
    url: "http://localhost:8787",
    authDb: "00000000-0000-0000-0000-000000000018",
    settingsCache: "00000000000000000000000000000183",
    hyperdrive: "00000000000000000000000000000181",
    hyperdriveEnterprise: "00000000000000000000000000000182",
    rateLimit: "1800",
  },
  // Where every change goes first. Test users and demo data only.
  staging: {
    worker: "learn-mcp-step-18-staging",
    url: "https://learn-mcp-step-18-staging.farooqbutt321123.workers.dev",
    authDb: "b5e9f3da-12d4-415d-8ba8-7cce0b62631e",
    settingsCache: "789ef4527636449f89b0a2f67307e19c",
    hyperdrive: "f2d2e1229c7f4eef832b710de6a2cc02",
    hyperdriveEnterprise: "fe6f198a591c49198e9ab44de135f689",
    rateLimit: "1802",
  },
  // What customers use.
  production: {
    worker: "learn-mcp-step-18",
    url: "https://learn-mcp-step-18.farooqbutt321123.workers.dev",
    authDb: "91d01f83-2d57-452f-9071-f597fe61f39b",
    settingsCache: "9a0b87378f54470c8cd0f2d6112061f9",
    hyperdrive: "4aa9ee6cf34444d8be5d5cb1ef36cbab",
    hyperdriveEnterprise: "77939a90d7c04ac1aa2cb59380b529e6",
    rateLimit: "1801",
  },
};

// The mode comes from --mode. The tests run in the mode "test". A build without a mode would be
// a production build, so the scripts in package.json always name one.
function environmentFor(mode: string | undefined) {
  if (mode === "staging" || mode === "production") {
    const environment = ENVIRONMENTS[mode];
    // Never build with a missing ID: the deploy could create or pick something else.
    if (Object.values(environment).includes("TO-CREATE")) throw new Error(`${mode} is not set up yet: fill in its IDs in cloudflare.config.ts.`);
    return environment;
  }
  if (mode === undefined || mode === "development" || mode === "test") return ENVIRONMENTS.development;
  // A typing mistake must not quietly become another environment.
  throw new Error(`Unknown mode "${mode}". Use staging or production.`);
}

export default defineConfig(({ mode }) => {
  const environment = environmentFor(mode);
  const { worker } = environment;
  // A queue has ONE consumer, so its name starts with the name of its own Worker. src/index.ts
  // looks at the end of the name ("-events") to know what a message is.
  const importsQueue = `${worker}-order-imports`;
  const eventsQueue = `${worker}-events`;
  const reportWorkflow = `${worker}-generate-sales-report`;
  return {
    accountId: "907228fdc08ec3bed7d9e531b0371c46",
    worker: {
      name: worker,
      entrypoint,
      // The newest date the installed local runtime supports, so tests run what is deployed. No
      // nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
      compatibilityDate: "2026-12-22",
      // Workers Logs keeps our JSON log lines, and tracing records what each request waited for
      // (src/observe.ts). A rate of 1 keeps everything, which fits the free plan at this size.
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
        traces: { enabled: true, headSamplingRate: 1 },
      },
      env: {
        // Better Auth's database: users, sessions, companies, members, OAuth clients and tokens.
        // Its tables come from the SQL files in migrations/ (npm run db:auth-migrate).
        AUTH_DB: bindings.d1({ id: environment.authDb, name: `${worker}-auth` }),
        // Hyperdrive: a pool of open connections in front of Neon, and the Worker's only way to
        // the business data. The address, with its password, is stored in Hyperdrive and not here.
        // Query caching is OFF: the cache matches on the query's text and values, and can't see
        // which company the transaction was set to.
        // Locally, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<binding> in .env stands in.
        //
        // One for each tenant database (step 7). src/db.ts picks between them, and nothing else may:
        // the shared database, and the enterprise company's own database in its own Neon project.
        HYPERDRIVE: bindings.hyperdrive({ id: environment.hyperdrive }),
        HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: environment.hyperdriveEnterprise }),
        // A copy of each company's settings. Every key starts with the company (src/tenant.ts).
        SETTINGS_CACHE: bindings.kv({ id: environment.settingsCache }),
        // One UserState object per person per company (src/user-state.ts): their draft order and
        // their limits. An object exists from the first call to its name.
        USER_STATE: bindings.durableObject({ worker, exportName: "UserState" }),
        // Yearly sales reports (src/report-workflow.ts): one durable job that waits for approval.
        SALES_REPORTS: bindings.workflow({ name: reportWorkflow, worker, exportName: "GenerateSalesReport" }),
        // This Worker is both ends of its queues: the tools send, and queue() in src/index.ts receives.
        ORDER_IMPORTS: bindings.queue({ name: importsQueue }),
        EVENTS: bindings.queue({ name: eventsQueue }),
        // Turns text into embeddings (src/embeddings.ts). With "npm run dev" each call goes to
        // Cloudflare and uses the account's daily allowance.
        AI: bindings.ai({ dev: { remote: true } }),
        // At most 300 requests a minute for each person in each company (src/index.ts). The
        // namespace is a number of our own choice, unique in the account.
        REQUEST_LIMIT: bindings.rateLimit({ namespace: environment.rateLimit, simple: { limit: 300, period: 60 } }),
        // "workers-ai" is the real model. The tests set "test", a stand-in without a network.
        EMBEDDINGS: bindings.text<string>("workers-ai"),
        BETTER_AUTH_URL: bindings.text<string>(environment.url),
        // Only the names. The values are typed in once per environment, and in .dev.vars locally.
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
      },
      exports: {
        // Keeps its data in SQLite, the only kind the free plan allows. Renaming or removing this
        // class needs an extra entry here, and a release that does it can't be rolled back.
        UserState: exports.durableObject({ storage: "sqlite" }),
        GenerateSalesReport: exports.workflow({ name: reportWorkflow }),
      },
      triggers: [
        // Up to 5 messages (250 rows) at once, or what there is after 2 seconds. Three more tries
        // after the first, then the dead-letter queue. At most two consumers at a time, so a big
        // import can't take every database connection.
        triggers.queue({ name: importsQueue, maxBatchSize: 5, maxBatchTimeout: 2, maxRetries: 3, deadLetterQueue: `${importsQueue}-dlq`, maxConcurrency: 2 }),
        // Marks the rows of a message that failed on every try, so its import still finishes. Many
        // tries, 5 minutes apart: a message that runs out of them here is deleted.
        triggers.queue({ name: `${importsQueue}-dlq`, maxBatchSize: 5, maxBatchTimeout: 2, maxRetries: 100, maxConcurrency: 1 }),
        // Four more tries, spread over about 7 minutes. Then the dead-letter queue gives up on that
        // one delivery. The event itself stays in Neon.
        triggers.queue({ name: eventsQueue, maxBatchSize: 10, maxBatchTimeout: 1, maxRetries: 4, deadLetterQueue: `${eventsQueue}-dlq`, maxConcurrency: 2 }),
        triggers.queue({ name: `${eventsQueue}-dlq`, maxBatchSize: 10, maxBatchTimeout: 2, maxRetries: 100, maxConcurrency: 1 }),
        // Once an hour: events that were saved but never handed to the queue (sweepEvents in
        // src/event-delivery.ts). Not more often, because every run wakes the databases.
        triggers.scheduled({ schedule: "17 * * * *" }),
      ],
    },
  };
});
