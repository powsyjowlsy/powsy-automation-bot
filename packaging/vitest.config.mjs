import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { root: fileURLToPath(new globalThis.URL(".", import.meta.url)), include: ["test/**/*.test.mjs"] },
});
