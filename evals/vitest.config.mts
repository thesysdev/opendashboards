import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const local = (database: string) => `postgres://opendashboards:opendashboards@localhost:54329/${database}`;

export default defineConfig({
  root: fileURLToPath(new URL("../", import.meta.url)),
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../", import.meta.url)),
      "server-only": fileURLToPath(new URL("../tests/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["evals/**/*.eval.ts"],
    testTimeout: 900_000,
    hookTimeout: 120_000,
    env: {
      // Its own two databases, both wiped by each run: never your development one.
      DATABASE_URL: process.env.EVAL_APP_DATABASE_URL ?? local("opendashboards_test"),
      EVAL_DATABASE_URL: process.env.EVAL_DATABASE_URL ?? local("opendashboards_eval"),
    },
  },
});
