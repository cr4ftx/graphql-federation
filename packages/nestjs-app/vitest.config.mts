import path from "path";

import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // esbuild doesn't emit decorator metadata, which Nest's DI needs to resolve constructor params.
  plugins: [swc.vite()],
  resolve: {
    alias: { src: path.resolve(import.meta.dirname, "src") },
  },
  test: {
    include: ["test/**/*.integration.test.ts"],
  },
});
