import type { HttpLimits } from "../runtimeLimits.ts";
import type { BrowserLimits } from "./browserLimits.ts";
import type { LspLimits } from "./lspLimits.ts";
import type { MaintenanceLimits } from "./maintenanceLimits.ts";
import type { MediaLimits } from "./mediaLimits.ts";
import type { PreviewLimits } from "./previewLimits.ts";
import type { ToolsLimits } from "./toolsLimits.ts";

/** 解析后的完整限制表（每段每项都有值）。 */
export interface ResolvedRuntimeLimits {
  readonly http: HttpLimits;
  readonly preview: PreviewLimits;
  readonly tools: ToolsLimits;
  readonly browser: BrowserLimits;
  readonly lsp: LspLimits;
  readonly media: MediaLimits;
  readonly maintenance: MaintenanceLimits;
}
