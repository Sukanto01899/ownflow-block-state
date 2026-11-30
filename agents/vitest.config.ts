import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // every agent's own tests: agents/<id>/test/*.test.ts, and the shared helpers' tests in agents/_lib
    include: ["*/test/**/*.test.ts", "_lib/**/*.test.ts"],
    exclude: ["_template/**", "node_modules/**", "dist/**"],
  },
});
