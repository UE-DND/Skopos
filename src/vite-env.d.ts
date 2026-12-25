/// <reference types="vite-plus/client" />

import type { PublicAppConfig } from "./shared/repoConfig";

declare global {
  const __APP_VERSION__: string;
  const __SKOPOS_CONFIG__: PublicAppConfig | undefined;
}
