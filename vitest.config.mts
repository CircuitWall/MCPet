import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    // Unit tests for main-process logic run in Node; renderer tests opt into
    // jsdom with a `@vitest-environment jsdom` docblock.
    environment: "node",
  },
});
