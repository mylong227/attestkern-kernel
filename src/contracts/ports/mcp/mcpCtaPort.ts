
import type { McpCtaRequest } from "./mcpCtaPort/mcpCtaRequest.ts";
export type { McpCtaRequest } from "./mcpCtaPort/mcpCtaRequest.ts";
export type { McpCtaVerdict } from "./mcpCtaPort/mcpCtaVerdict.ts";

import type { McpCtaVerdict } from "./mcpCtaPort/mcpCtaVerdict.ts";

/** CTA 端口：缺省不注入 ⇒ 不检查 `_meta.ctxIsolation`（零行为变更）。 */
export interface McpCtaPort {
  verify(request: McpCtaRequest): McpCtaVerdict;
}
