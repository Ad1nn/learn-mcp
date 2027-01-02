import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Builds the Worker (cf dev, cf build, cf deploy). The widgets have their own build:
// scripts/build-widgets.ts.
export default defineConfig({
  plugins: [cloudflare()],
  resolve: {
    // Some of our packages import Zod as "zod" and others as "zod/v4". Bundled separately, they
    // become two copies of Zod that don't recognise each other's schemas, and the Worker stops at
    // startup with "ZodLazy is not a constructor". This points both names at one copy.
    alias: { "zod/v4": "zod" },
  },
});
