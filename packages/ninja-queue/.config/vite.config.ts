import { mergeConfig, defineConfig } from "vite-plus";

import { packConfig } from "../../../.config/vite.pkg.configs.ts";

export default defineConfig(
  mergeConfig(packConfig(import.meta.dirname), {
    pack: {
      platform: "neutral",
    },
  }),
);
