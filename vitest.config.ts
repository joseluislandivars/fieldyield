import { execSync } from "node:child_process";
import path from "node:path";
import { defineConfig } from "vitest/config";

const commit = execSync("node scripts/resolve-app-commit.mjs", { encoding: "utf8" }).trim();

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", ...(process.env.FIELDYIELD_TEST_DATABASE_URL ? ["tests/**/*.integration.ts"] : [])],
    env: {
      NEXT_PUBLIC_APP_COMMIT: commit,
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
