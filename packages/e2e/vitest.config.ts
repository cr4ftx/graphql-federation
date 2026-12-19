import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.e2e.test.ts"],
    // Booting postgres, both subgraphs (nest compiles on start) and the router takes a while.
    hookTimeout: 180_000,
  },
});
