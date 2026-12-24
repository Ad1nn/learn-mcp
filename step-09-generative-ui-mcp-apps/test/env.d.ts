import type { D1Migration } from "cloudflare:test";

// Bindings that only exist in tests (see vitest.config.ts).
declare global {
  // Vite's way to read other files into a test. The Workers runtime has no file system.
  interface ImportMeta {
    glob<T>(pattern: string, options: { query: string; import: string; eager: true }): Record<string, T>;
  }
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      TEST_OWNER_URL: string;
      ENTERPRISE_TEST_OWNER_URL: string;
    }
  }
}
