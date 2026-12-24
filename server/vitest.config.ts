import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Only a test that hangs should meet these limits, also on a busy computer: some tests
    // start programs or copy Node, and a wait gives up after 1 second unless told otherwise.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 10_000 } },
  },
});
