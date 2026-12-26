import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    // Two thirds of the cores, so the gate's other checks have room beside it.
    maxWorkers: Math.max(4, Math.floor((availableParallelism() * 2) / 3)),
    // On a machine busy with other work a healthy test can take ten times as
    // long: 5 s, the default, failed 19 of them in a month. A hang still fails.
    testTimeout: 20_000,
    // Settings a deploy shell exports, which change what the code under test
    // does. A test that wants one on sets it itself.
    env: { NEXT_PUBLIC_GITHUB_CONNECT: "", VIDEO_PRUNE: "" },
    projects: [
      {
        extends: true,
        test: {
          name: "server",
          environment: "node",
          include: ["src/server/**/*.test.ts", "src/app/api/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "client",
          environment: "jsdom",
          setupFiles: ["./vitest.setup.ts"],
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
          exclude: ["src/server/**/*.test.ts", "src/app/api/**/*.test.ts"],
        },
      },
    ],
  },
});
