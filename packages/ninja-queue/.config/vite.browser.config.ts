import { mergeConfig, defineConfig } from "vite-plus";

import { browserTestConfig } from "../../../.config/package-vite-configs.ts";

export default defineConfig(
  mergeConfig(browserTestConfig(import.meta.dirname), {
    test: {
      exclude: ["tests/**/*.server.test.ts"],
      include: ["tests/**/*.test.ts"],
      coverage: {
        exclude: ["src/index.ts"],
        include: ["src/**/*.ts"],
        reportsDirectory: "./coverage/browser",
      },
    },
  }),
);
