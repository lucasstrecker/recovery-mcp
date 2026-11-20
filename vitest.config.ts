import { defineConfig } from "vitest/config";

// Unit tests run in plain Node with a fake fetch: no WHOOP account or Cloudflare needed.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], environment: "node" } });
