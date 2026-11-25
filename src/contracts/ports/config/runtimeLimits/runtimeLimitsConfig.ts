import type { HttpLimits } from "../runtimeLimits.ts";
import type { BrowserLimits } from "./browserLimits.ts";
import type { LspLimits } from "./lspLimits.ts";
import type { MaintenanceLimits } from "./maintenanceLimits.ts";
import type { MediaLimits } from "./mediaLimits.ts";
import type { PreviewLimits } from "./previewLimits.ts";
import type { ToolsLimits } from "./toolsLimits.ts";

/** `omniharness.json` 的 `limits` 段（逐项可选：写了哪项就覆盖哪项）。 */
export interface RuntimeLimitsConfig {
  readonly http?: Partial<HttpLimits> | undefined;
  readonly preview?: Partial<PreviewLimits> | undefined;
  readonly tools?: Partial<ToolsLimits> | undefined;
  readonly browser?: Partial<BrowserLimits> | undefined;
  readonly lsp?: Partial<LspLimits> | undefined;
  readonly media?: Partial<MediaLimits> | undefined;
  readonly maintenance?: Partial<MaintenanceLimits> | undefined;
}
